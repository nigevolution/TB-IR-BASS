import fs from "node:fs";
import path from "node:path";
import { renderCompatMatrixHtml } from "./compat-matrix-data.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
const INDEX_HTML_PATH = path.join(ROOT, "public", "index.html");
const srcHtml = fs.readFileSync(INDEX_HTML_PATH, "utf-8");

const styleMatch = srcHtml.match(/<style>([\s\S]*?)<\/style>/);
if (!styleMatch) {
  throw new Error("Could not extract <style> block from public/index.html");
}
const sharedCss = styleMatch[1];

const INTL_EXTRA_CSS = `
  .tb-intl-lang-switch {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 4px;
    border-radius: 999px;
    border: 1px solid rgba(255,255,255,0.14);
    background: rgba(255,255,255,0.04);
  }
  .tb-intl-lang-link {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 5px 10px;
    border-radius: 999px;
    font-size: 12px;
    font-weight: 800;
    letter-spacing: 0.04em;
    text-decoration: none;
    color: rgba(255,255,255,0.72);
    transition: background 0.18s ease, color 0.18s ease;
  }
  .tb-intl-lang-link:hover { color: #fff; }
  .tb-intl-lang-link.is-active {
    background: var(--accent, #ff8a1f);
    color: #0d0f14;
  }
  .tb-intl-price-note {
    text-align: center;
    max-width: 780px;
    margin: 0 auto 20px;
    padding: 12px 18px;
    border-radius: 12px;
    border: 1px solid rgba(255,154,60,0.28);
    background: rgba(255,154,60,0.07);
    color: rgba(255,255,255,0.86);
    font-size: 13.5px;
    line-height: 1.5;
  }
  .tb-intl-buy-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    text-decoration: none;
  }
  .tb-cart-empty {
    list-style: none;
    padding: 20px 14px;
    text-align: center;
    color: rgba(255,255,255,0.68);
    font-size: 13.5px;
  }
  .tb-cart-item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 12px 14px;
    border-radius: 12px;
    border: 1px solid rgba(255,255,255,0.1);
    background: rgba(255,255,255,0.03);
    margin-bottom: 10px;
  }
  .tb-cart-item strong { display: block; font-size: 14px; color: #fff; }
  .tb-cart-item span { font-family: "JetBrains Mono", monospace; font-size: 13px; color: #ff9a3c; }
  .tb-cart-remove-btn {
    border: 1px solid rgba(255,255,255,0.18);
    background: rgba(255,255,255,0.05);
    color: #fff;
    width: 32px;
    height: 32px;
    border-radius: 8px;
    font-size: 18px;
    cursor: pointer;
  }
  .tb-video-dialog-buy {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    text-decoration: none;
  }
  .tb-intl-modal-note {
    margin: 8px 0 0;
    font-size: 12px;
    color: rgba(255,255,255,0.68);
    text-align: center;
  }
  .tb-feedback-origin-note {
    text-align: center;
    font-size: 12.5px;
    color: rgba(255,255,255,0.62);
    margin: 14px auto 0;
  }
  .tb-top-strip-intl {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 4px 10px;
    flex-wrap: wrap;
    background: linear-gradient(90deg, #131823, #1e2433, #131823);
    border-bottom: 1px solid rgba(255,154,60,0.28);
    color: rgba(255,255,255,0.92);
    font-size: 12.5px;
    font-weight: 700;
    padding: 8px 14px;
    text-align: center;
  }
  .tb-top-strip-intl strong { color: #ff9a3c; }
  .tb-card-media {
    position: relative;
    width: 100%;
    aspect-ratio: 4 / 3;
    overflow: hidden;
    border-radius: 14px 14px 0 0;
    background: #0c0e13;
  }
  .tb-card-photo {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }
  .tb-price-current {
    font-family: "JetBrains Mono", monospace;
    font-size: 1.45rem;
    font-weight: 800;
    color: #fff;
  }
  #produtos.grid .card {
    display: flex;
    flex-direction: column;
    height: 100%;
  }
  #produtos.grid .tb-card-body {
    flex: 1 1 auto;
  }
  #produtos.grid .tb-card-footer {
    margin-top: auto;
  }
  .gear-pedal-badge {
    gap: 10px;
  }
  .tb-media-controls {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: center;
    gap: 8px 12px;
    margin: 12px auto 0;
    padding: 8px 12px;
    max-width: 100%;
    border-radius: 12px;
    border: 1px solid rgba(255,255,255,0.12);
    background: rgba(15,19,28,0.88);
  }
  .tb-media-group {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    flex-wrap: wrap;
    justify-content: center;
  }
  .tb-media-label {
    font-size: 11px;
    font-weight: 800;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    color: rgba(255,255,255,0.62);
    margin-right: 2px;
  }
  .tb-media-pill {
    border: 1px solid rgba(255,255,255,0.16);
    background: rgba(255,255,255,0.04);
    color: rgba(255,255,255,0.86);
    font-size: 11.5px;
    font-weight: 700;
    padding: 4px 10px;
    border-radius: 999px;
    cursor: pointer;
    transition: background 0.16s ease, color 0.16s ease, border-color 0.16s ease;
  }
  .tb-media-pill:hover {
    border-color: rgba(255,154,60,0.6);
    color: #fff;
  }
  .tb-media-pill[aria-pressed="true"] {
    background: var(--accent, #ff8a1f);
    border-color: var(--accent, #ff8a1f);
    color: #0d0f14;
  }
  .tb-media-note {
    font-size: 11px;
    color: rgba(255,255,255,0.68);
    font-weight: 600;
  }
  .tb-sales-video-play[hidden],
  .tb-sales-video-frame.has-started .tb-sales-video-play {
    display: none !important;
  }
  video::cue {
    background: rgba(10,12,18,0.92);
    color: #fff;
    font-family: "Plus Jakarta Sans", sans-serif;
    font-size: 14px;
    font-weight: 600;
    line-height: 1.35;
  }
  @media (max-width: 768px) {
    .tb-nav-inner { gap: 6px; }
    .tb-site-cta { display: none; }
    .tb-cart-label { display: none; }
    .tb-intl-lang-switch { padding: 2px; gap: 1px; }
    .tb-intl-lang-link { padding: 4px 6px; font-size: 10.5px; }
    .tb-cart-header-btn { height: 34px; padding: 0 7px; gap: 4px; }
  }
  @media (max-width: 520px) {
    .gear-pedal-badge {
      flex-direction: column;
      align-items: flex-start !important;
      gap: 6px;
    }
    .tb-cart-sticky-inner { gap: 8px; }
    .tb-cart-sticky-summary { white-space: normal; line-height: 1.25; font-size: 11.5px; }
    .tb-cart-sticky-actions { gap: 6px; flex-shrink: 0; }
    html.tb-has-cart-bar #whats-menu-wrap {
      bottom: calc(96px + env(safe-area-inset-bottom, 0px));
    }
  }
`;

const LOCALES = {
  en: {
    htmlLang: "en",
    ogLocale: "en_US",
    title: "Bass Impulse Responses (24-bit WAV, AM4Data & NAM) | TB-BASS IR",
    desc: "Studio-grade bass IRs for M-VAVE Tank-B, Cuvave Cube Baby Bass, Mooer, Ampero, Boss, Zoom B6, and DAW plugins. Pay securely in USD via Card, PayPal, or Apple Pay.",
    canonical: "https://tbbassir.com.br/en/",
    topStrip: "<strong>GLOBAL EDITION • USD CHECKOUT</strong> <span>2 IRs = 10% · 3 IRs = 20% · 4+ IRs = 30% OFF your total • Card, PayPal &amp; Apple Pay</span>",
    navAria: "Primary navigation",
    navHome: "Home",
    navReviews: "Reviews",
    navDemo: "Demo",
    navTones: "Tones",
    navFaq: "FAQ",
    navCta: "Shop Tones",
    cartLabel: "Cart",
    menuAria: "Open menu",
    kitTag: "CUSTOM BUNDLE • AUTOMATIC SAVINGS",
    kitHeadline: "Build your custom bundle: up to 30% OFF",
    kitSubcopy: "No fixed combos: pick 2 IRs (10% OFF), 3 IRs (20% OFF), or 4+ IRs (30% OFF your total) automatically in your USD cart.",
    kitTiers: [
      { tier: 2, count: "2 IRs", state: "Automatic", pct: "10% OFF", title: "Stage Duo", desc: "Switch between two classic bass voices on the same pedal." },
      { tier: 3, count: "3 IRs", state: "Automatic", pct: "20% OFF", title: "Versatile Set", desc: "Cover vintage, modern, and slap tones with progressive savings." },
      { tier: 4, count: "4+ IRs", state: "Best Value", pct: "30% OFF", title: "Pro Bundle", desc: "Unlock 30% OFF your total starting at 4 IRs and pay the fixed processor fee only once." }
    ],
    kitMeterFallback: "Your bundle: 0 of 4 IRs • Choose 2 IRs for 10% OFF, 3 IRs for 20% OFF, or 4+ IRs for 30% OFF your total.",
    kitQuickFill: "⚡ Try 4 best sellers (see 30% OFF)",
    kitCta: "Pick my IRs below ↓",
    kitPayNote: "Pay in USD via international Card, PayPal, or Apple Pay. Instant 24-bit WAV download; AM4Data & NAM unlock after 7 days in Cakto.",
    cartTitle: "Your USD IR Bundle",
    cartClose: "Close",
    cartSubtotal: "Subtotal",
    cartTotal: "Total",
    cartClear: "Clear cart",
    cartStickyView: "View cart",
    cartStickyGo: "Checkout",
    cartNote: "Card, PayPal & Apple Pay accepted in USD. Any local digital tax required by your country is displayed at checkout. WAV 24-bit is instant; AM4Data & NAM unlock in 7 days.",
    kicker: "TB-BASS IR • 24-BIT WAV • AM4DATA • NAM",
    h1: "Boutique bass tones straight on your pedalboard.",
    heroCopy: "20 reference bass captures in 24-bit / 48 kHz WAV, AM4Data (M-VAVE AM4), and NAM (v0.7.0 / 48 kHz) formats. Bring iconic studio bass character directly to your multi-FX unit or DAW.",
    feats: [
      "24-bit / 48 kHz mono WAV, AM4Data (M-VAVE AM4), and NAM v0.7.0 captures",
      "WAV IR for IR-capable rigs; AM4Data for M-VAVE AM4 FW; NAM for DAW / compatible hosts",
      "Instant .WAV 24-bit download; AM4Data & NAM unlock after 7 days in Cakto"
    ],
    ctaPrimary: "Browse Bass Tones",
    ctaSecondary: '<span aria-hidden="true">▶</span> Hear the tone demos',
    socialProof: "<strong>Verified bassists</strong> • Real feedback & screenshots from active players →",
    stageRank: "⚡ STUDIO SIGNAL → PEDALBOARD",
    stageName: "BASS + PEDALBOARD",
    trust: [
      "24-bit WAV, AM4Data & NAM",
      "Instant digital download",
      "Card, PayPal & Apple Pay",
      "Post-sale WhatsApp support"
    ],
    devicesTitle: "COMPATIBILITY BY FORMAT, HARDWARE MODEL, AND RELEASE TIMING",
    compatCards: [
      {
        cls: "is-wav",
        title: "WAV IR (.wav 24-bit / 48 kHz)",
        badgeCls: "is-now",
        badge: "⚡ Immediate release",
        desc: "Universal mono 24-bit / 48 kHz file (PCM/Extensible) for IR-capable multi-FX units and VST/AU plugins. 44.1 kHz-only units require editor resampling or WAV conversion.",
        pills: [
          "M-VAVE Tank-B", "M-VAVE MK-300", "M-VAVE MK-20", "Cuvave Cube Baby Bass",
          "Darkglass Anagram", "Dimehead NAM Player", "HeadRush Prime", "Two Notes OPUS",
          "Mooer GE150 / GE200 / GE250 / GE300", "Hotone Ampero / Ampero II",
          "Valeton GP-200", "Line 6 Helix / HX Stomp", "Boss GT-1000 / GX-100", "Zoom B6"
        ],
        note: "Cube Baby Bass uses CubeSuite (legacy USB) or Midi Suite. See exact per-model requirements in the matrix below."
      },
      {
        cls: "is-am4",
        title: "AM4Data (M-VAVE format)",
        badgeCls: "is-7d",
        badge: "🔒 After 7 days",
        desc: "Proprietary <strong>.am4Data</strong> file (<code>AM4\\0</code> header, 7,868 bytes) unlocked in your Members Area after 7 days. Official M-VAVE docs list AM4 firmware updates (<strong>M-UPGRADE-NTFS</strong>) for <strong>Tank-B</strong>, <strong>MK-300</strong>, and <strong>MK-20</strong>.",
        pills: ["M-VAVE Tank-B / Tank-Bv2", "M-VAVE MK-300", "M-VAVE MK-20 / MK-20 V2"],
        note: "Requires compatible AM4 firmware (confirm installed version). Managed via <strong>M-EFCS</strong>; conversion/training via <strong>SINCO ANN V3.0.0</strong> (Effect Training). Not listed for Cube Baby Bass or other brands."
      },
      {
        cls: "is-nam",
        title: "NAM (Neural Amp Modeler)",
        badgeCls: "is-7d",
        badge: "🔒 After 7 days",
        desc: "Neural capture <strong>.nam v0.7.0 / 48 kHz</strong> (<strong>SlimmableContainer / WaveNet</strong>; Linear on Synth Bass) unlocked in your Members Area after 7 days.",
        pills: ["Neural Amp Modeler Plugin (DAW)", "Darkglass Anagram / Dimehead / HeadRush (check variant)"],
        note: "Hardware support for <code>SlimmableContainer v0.7.0</code> depends on firmware and variant (not physically tested on every unit). See full per-model matrix below."
      }
    ],
    reviewsKicker: "Real feedback",
    reviewsTitle: "Players who tested it heard the difference.",
    reviewsIntro: "Verified community feedback from active bassists using TB-BASS IR live and in the studio.",
    reviewsPlayBtn: "Watch real clips (0:35)",
    reviewsAudioLabel: "🔊 Real customer audio & messages",
    fbVideoSrc: "/videos/premium/feedbacks-reais-en.mp4",
    mediaAudioLabel: "Audio",
    mediaCcLabel: "CC",
    mediaCcOff: "Off",
    mediaOrigAudio: "Original PT",
    mediaFbAudioNote: "Dubbed voiceover • Original SFX & music",
    reviewsStackLabel: "↗ Tap to zoom original screenshots",
    reviewsOrigin: "Quotes translated from verified customer feedback (original screenshots in Portuguese).",
    quotes: [
      { text: "“Awesome — hope it sounds this good on my Cort too 🙌”", who: "~ Nascimento", tag: "IR Support" },
      { text: "“Amazing tone, absolutely perfect. Congrats Silas and Elbs.”", who: "~ wyll 🎸", tag: "Sadowsky Metroline" },
      { text: "“Excellent.”", who: "~ Jefferson", tag: "IR Support" },
      { text: "“Just tested it — sounds incredible! Now I can EQ to taste with zero mud.”", who: "~ Jaime Néo", tag: "Fender Ultra II" },
      { text: "“Loaded it on my Jazz Bass — huge punch, spot-on tone, shakes the whole room!”", who: "~ Davidson Soares", tag: "Fender Ultra II" }
    ],
    demoKicker: "VIDEO COMPARISON",
    demoTitle: "Choose by character. Find the voice that fits your bass.",
    demoSub: "Hear <strong>Music Man</strong>, <strong>MTD</strong>, and <strong>Fender 78</strong> IRs side by side. Use headphones to catch the low-end detail.",
    demoPlay: "Play video",
    demoVideoSrc: "/videos/premium/criativo-1-en.mp4",
    demoPanelTitle: "3 tones featured in this demo",
    demoPanelDesc: "Click any model below to jump straight to its catalog card.",
    demoItems: [
      { id: "music-man", title: "Music Man IR", tag: "Aggressive punch &amp; crisp slap" },
      { id: "mtd", title: "MTD 535-24 IR", tag: "Boutique dynamics &amp; organic mids" },
      { id: "fender-1978", title: "Fender 1978 IR", tag: "Warm vintage lows &amp; classic sparkle" }
    ],
    demoGo: "View card →",
    demoCompareLabel: "Also hear all 20 tones (10s each) on the same groove",
    demoAllModalBtn: "Compare all 20 tones on the same groove",
    demoAllBtn: "See all 20 bass tones",
    navKicker: "FIND IT FASTER",
    navTitle: "What bass tone character are you looking for?",
    searchLabel: "Search IR by bass or brand",
    searchPlaceholder: "Search bass or brand (e.g., Fender, Sadowsky, Fodera, MTD)...",
    filterAll: "All",
    filterVintage: "Vintage",
    filterModern: "Modern",
    filterHiFi: "Hi-Fi",
    filterPunch: "Punch / Slap",
    priceBanner: "All prices shown in <strong>USD</strong>. Checkout accepts international Credit/Debit Cards, <strong>PayPal</strong>, and <strong>Apple Pay</strong>. Any local digital tax required by your country is displayed at checkout.",
    emptyTitle: "No tones match that search",
    emptyCopy: "Try another bass name or clear the filters to see all 20 models.",
    emptyBtn: "Show all tones",
    faqTitle: "Frequently Asked Questions",
    faqs: [
      {
        q: "What is a bass Impulse Response (IR)?",
        a: "It is a high-resolution acoustic capture (24-bit WAV) that recreates the sonic imprint and cabinet response of iconic basses directly inside your pedalboard or DAW."
      },
      {
        q: "Which pedalboards and plugins are supported?",
        a: "WAV IR (.wav mono 24-bit / 48 kHz, immediate release): IR-capable units including M-VAVE Tank-B, MK-300, MK-20, Cuvave Cube Baby Bass, Darkglass Anagram, Dimehead NAM Player, HeadRush Prime / Core / Flex Prime, MOD Dwarf, Two Notes OPUS, Hotone Ampero / Ampero II, Valeton GP-200, Sonicake Pocket Master, Mooer GE150 / GE200 / GE250 / GE300, Line 6 Helix / HX Stomp, Boss GT-1000 / GT-1000CORE / GX-100, Zoom B6, and VST/AU IR Loader plugins. 44.1 kHz units require conversion. AM4Data (after 7 days): proprietary M-VAVE format for Tank-B, MK-300, and MK-20 with compatible AM4 firmware (M-UPGRADE-NTFS / M-EFCS; conversion via SINCO ANN V3.0.0). NAM (.nam v0.7.0 / 48 kHz SlimmableContainer/WaveNet, after 7 days): free official Neural Amp Modeler plugin (DAW); on hardware, verify firmware and accepted variant (not physically tested on every model).",
        items: [
          "<strong>WAV IR (.wav mono 24-bit / 48 kHz — immediate release):</strong> IR-capable units including M-VAVE Tank-B, MK-300, MK-20, Cuvave Cube Baby Bass, Darkglass Anagram, Dimehead NAM Player, HeadRush Prime / Core / Flex Prime, MOD Dwarf, Two Notes OPUS, Hotone Ampero / Ampero II, Valeton GP-200, Sonicake Pocket Master, Mooer GE150 / GE200 / GE250 / GE300, Line 6 Helix / HX Stomp, Boss GT-1000 / GT-1000CORE / GX-100, Zoom B6, and VST/AU IR Loader plugins. 44.1 kHz units require editor/WAV conversion.",
          "<strong>AM4Data (.am4Data — after 7 days):</strong> proprietary M-VAVE format (AM4\\0 header) for <strong>M-VAVE Tank-B</strong>, <strong>MK-300</strong>, and <strong>MK-20</strong> with compatible <strong>AM4 firmware</strong> (<strong>M-UPGRADE-NTFS</strong> / <strong>M-EFCS</strong>; conversion/training via <strong>SINCO ANN V3.0.0</strong>). Not listed for Cube Baby Bass or other brands.",
          "<strong>NAM (.nam v0.7.0 / 48 kHz SlimmableContainer/WaveNet — after 7 days):</strong> supported by the free official <strong>Neural Amp Modeler</strong> plugin (DAW/desktop). On NAM-capable hardware (Darkglass Anagram, Dimehead, HeadRush Prime/Core/Flex Prime, MOD Dwarf, Hotone Ampero II, M-VAVE AM4/NAM A2) or editor conversion (Valeton SnapTone, Sonicake Clone), check firmware and accepted variant before importing."
        ]
      },
      {
        q: "How is my order delivered?",
        a: "Immediately after payment confirmation via Card, PayPal, or Apple Pay, your 24-bit WAV IR download link arrives by email and inside your Cakto Members Area. AM4Data and NAM files unlock automatically after 7 days."
      },
      {
        q: "What language are the video tutorials in?",
        a: "The step-by-step video walkthroughs inside the Members Area feature Portuguese audio with clear on-screen visual highlights and written instructions in English."
      },
      {
        q: "Do you offer support after purchase?",
        a: "Yes — reach us directly on Official WhatsApp if you need help importing the files or balancing the tone for your specific bass and strings."
      }
    ],
    supportKicker: "Post-purchase support & guarantee",
    supportTitle: "Direct Official WhatsApp support until your tone dials in.",
    supportLead: "Purchased through official TB-BASS IR channels? You get hands-on technical guidance to load and dial in the files on your rig, backed by our 7-day refund guarantee.",
    supportCards: [
      { title: "How we help", body: "Step-by-step loading help (M-EFCS, CubeSuite, or IR Loader), Members Area access questions, and basic EQ guidance to match your bass." },
      { title: "Response & guarantee", body: "Official WhatsApp reply within <strong>24 business hours</strong>. <strong>7-day full refund guarantee</strong> with zero fees under our <a href=\"/politica-de-devolucao/\" style=\"color:#86efac;text-decoration:underline;\">Refund Policy</a>." },
      { title: "Good to know", body: "For the closest match to the demo recordings, <strong>fresh or lightly used strings</strong> are recommended. Support and updates cover official-channel orders only." }
    ],
    supportWaAnchor: "Go to Official WhatsApp ↓",
    supportPolicyBtn: "View 7-day Refund Policy",
    footerPromoNote: "USD automatic bundle discount: 2 IRs = 10% OFF · 3 IRs = 20% OFF · 4+ IRs = 30% OFF your total.",
    footerBundleLink: "Build Your Bundle (4+ IRs = 30% OFF)",
    footerDesc: "Digital bass Impulse Responses (24-bit / 48 kHz mono WAV) delivered instantly by email; AM4Data (M-VAVE AM4) and NAM (v0.7.0 / 48 kHz) captures unlock after 7 days in the Cakto Members Area.",
    footerNav: "Navigation",
    footerCatalog: "Tone Catalog",
    footerDemo: "Video Comparison",
    footerSupportTitle: "Support & Policies",
    footerSupportLabel: "Support:",
    footerWa: "Official WhatsApp",
    footerRefund: "Refund Policy",
    footerPrivacy: "Privacy Policy",
    footerTerms: "Terms of Use",
    footerRights: "© TB-BASS IR — All rights reserved.",
    footerProc: "Secure USD checkout & delivery via Cakto",
    footerLegal: "<b>Legal Notice:</b> <b>TB-BASS IR</b> sells exclusively <b>digital audio files in IR (.WAV mono 24-bit / 48 kHz), AM4Data (.am4Data — proprietary M-VAVE AM4 format), and NAM (.nam v0.7.0 / 48 kHz — Neural Amp Modeler) formats</b>. We do not sell physical musical instruments. For best results, fresh or lightly used strings are recommended. Redistribution, resale, or unauthorized sharing of these files is strictly prohibited.",
    waAria: "Open Official WhatsApp support",
    stageAlts: [
      "5-string bass connected to pedalboard with TB-BASS IR waveform",
      "Fender Ultra II Jazz Bass",
      "Sadowsky Metroline Bass",
      "Yamaha TRB JP2 John Patitucci"
    ],
    stageNames: ["BASS + PEDALBOARD", "FENDER ULTRA II", "SADOWSKY METROLINE", "YAMAHA TRB JP2"],
    stageRanks: ["⚡ STUDIO SIGNAL → PEDALBOARD", "🔥 #1 BEST SELLER", "🔥 #2 BEST SELLER", "🔥 #3 BEST SELLER"],
    schemaName: "TB-BASS IR — Global USD Catalog",
    schemaItems: [
      { pos: 1, name: "Fender Ultra 2 IR", price: "15.90", img: "fender-ultra-2.jpg", sku: "TBBASS-USD-FENDER-ULTRA2", url: "https://pay.cakto.com.br/xt9fy3s" },
      { pos: 2, name: "Sadowsky Metroline Jazz IR", price: "10.90", img: "sadowsky-metroline.jpg", sku: "TBBASS-USD-SADOWSKY-METRO", url: "https://pay.cakto.com.br/pfw8r6u" },
      { pos: 3, name: "TRB JP2 IR", price: "18.90", img: "trb-jp2.jpg", sku: "TBBASS-USD-TRB-JP2", url: "https://pay.cakto.com.br/7mvfuyw" }
    ]
  },
  es: {
    htmlLang: "es",
    ogLocale: "es_LA",
    title: "Impulse Responses para Bajo (WAV 24-bit, AM4Data y NAM) | TB-BASS IR",
    desc: "IRs de estudio para bajo compatibles con M-VAVE Tank-B, Cuvave Cube Baby Bass, Mooer, Ampero, Boss, Zoom B6 y plugins. Pago seguro en USD con Tarjeta, PayPal y Apple Pay.",
    canonical: "https://tbbassir.com.br/es/",
    topStrip: "<strong>EDICIÓN INTERNACIONAL • PAGO EN USD</strong> <span>2 IRs = 10% · 3 IRs = 20% · 4+ IRs = 30% OFF en el total • Tarjeta, PayPal y Apple Pay</span>",
    navAria: "Navegación principal",
    navHome: "Inicio",
    navReviews: "Reseñas",
    navDemo: "Demo",
    navTones: "Timbres",
    navFaq: "Preguntas",
    navCta: "Ver Tienda",
    cartLabel: "Carrito",
    menuAria: "Abrir menú",
    kitTag: "PACK PERSONALIZADO • DESCUENTO AUTOMÁTICO",
    kitHeadline: "Arma tu pack libre: hasta 30% OFF",
    kitSubcopy: "Sin combos cerrados: elige 2 IRs (10% OFF), 3 IRs (20% OFF) o 4+ IRs (30% de descuento en el total) automáticamente en tu carrito en USD.",
    kitTiers: [
      { tier: 2, count: "2 IRs", state: "Automático", pct: "10% OFF", title: "Dúo de Escenario", desc: "Alterna entre dos bajos clásicos en la misma pedalera." },
      { tier: 3, count: "3 IRs", state: "Automático", pct: "20% OFF", title: "Set Versátil", desc: "Cubre vintage, moderno y slap con ahorro progresivo." },
      { tier: 4, count: "4+ IRs", state: "Mejor Valor", pct: "30% OFF", title: "Pack Pro", desc: "Desde 4 IRs obtienes 30% de descuento en el total y pagas la tarifa fija de pasarela una sola vez." }
    ],
    kitMeterFallback: "Tu pack: 0 de 4 IRs • Elige 2 IRs y obtén 10%, 3 IRs y obtén 20%, o 4+ IRs y obtén 30% de descuento en el total.",
    kitQuickFill: "⚡ Probar 4 más vendidos (ver 30% OFF)",
    kitCta: "Elegir mis IRs abajo ↓",
    kitPayNote: "Pago en USD vía Tarjeta internacional, PayPal o Apple Pay. Entrega inmediata WAV 24-bit; AM4Data y NAM en 7 días en Cakto.",
    cartTitle: "Tu Carrito de IRs (USD)",
    cartClose: "Cerrar",
    cartSubtotal: "Subtotal",
    cartTotal: "Total",
    cartClear: "Vaciar carrito",
    cartStickyView: "Ver carrito",
    cartStickyGo: "Finalizar",
    cartNote: "Aceptamos Tarjeta, PayPal y Apple Pay en USD. Cualquier impuesto digital local se muestra antes de pagar. WAV 24-bit inmediato; AM4Data y NAM en 7 días.",
    kicker: "TB-BASS IR • WAV 24-BIT • AM4DATA • NAM",
    h1: "Timbres de bajo boutique directo en tu pedalera.",
    heroCopy: "Capturas de 20 bajos de referencia en WAV 24-bit / 48 kHz, AM4Data (M-VAVE AM4) y NAM (v0.7.0 / 48 kHz). Lleva el carácter de estudio directamente a tu pedalera o DAW.",
    feats: [
      "WAV 24-bit / 48 kHz mono, AM4Data (M-VAVE AM4) y capturas NAM v0.7.0",
      "WAV IR para equipos con IR; AM4Data para M-VAVE AM4 FW; NAM para DAW / hosts compatibles",
      "Descarga inmediata de .WAV 24-bit; AM4Data y NAM se liberan a los 7 días en Cakto"
    ],
    ctaPrimary: "Explorar Timbres",
    ctaSecondary: '<span aria-hidden="true">▶</span> Escuchar los timbres',
    socialProof: "<strong>Bajistas verificados</strong> • Reseñas y capturas reales de clientes activos →",
    stageRank: "⚡ SEÑAL DE ESTUDIO → PEDALERA",
    stageName: "BAJO + PEDALERA",
    trust: [
      "WAV 24-bit, AM4Data y NAM",
      "Entrega digital inmediata",
      "Tarjeta, PayPal y Apple Pay",
      "Soporte por WhatsApp"
    ],
    devicesTitle: "COMPATIBILIDAD POR FORMATO, MODELO Y PLAZO DE LIBERACIÓN",
    compatCards: [
      {
        cls: "is-wav",
        title: "WAV IR (.wav 24-bit / 48 kHz)",
        badgeCls: "is-now",
        badge: "⚡ Liberación inmediata",
        desc: "Archivo universal mono de 24-bit / 48 kHz (PCM/Extensible) para pedaleras con IR Loader y plugins VST/AU. Equipos de 44.1 kHz requieren conversión en el editor o conversor WAV.",
        pills: [
          "M-VAVE Tank-B", "M-VAVE MK-300", "M-VAVE MK-20", "Cuvave Cube Baby Bass",
          "Darkglass Anagram", "Dimehead NAM Player", "HeadRush Prime", "Two Notes OPUS",
          "Mooer GE150 / GE200 / GE250 / GE300", "Hotone Ampero / Ampero II",
          "Valeton GP-200", "Line 6 Helix / HX Stomp", "Boss GT-1000 / GX-100", "Zoom B6"
        ],
        note: "Cube Baby Bass usa CubeSuite (legado USB) o Midi Suite. Consulta los requisitos exactos en la matriz inferior."
      },
      {
        cls: "is-am4",
        title: "AM4Data (formato M-VAVE)",
        badgeCls: "is-7d",
        badge: "🔒 A los 7 días",
        desc: "Archivo propietario <strong>.am4Data</strong> (cabecera <code>AM4\\0</code>, 7.868 bytes) liberado en tu Área de Miembros a los 7 días. La documentación oficial M-VAVE ofrece firmware AM4 (<strong>M-UPGRADE-NTFS</strong>) para <strong>Tank-B</strong>, <strong>MK-300</strong> y <strong>MK-20</strong>.",
        pills: ["M-VAVE Tank-B / Tank-Bv2", "M-VAVE MK-300", "M-VAVE MK-20 / MK-20 V2"],
        note: "Requiere firmware AM4 compatible (confirma la versión instalada). Gestión vía <strong>M-EFCS</strong>; conversión/entrenamiento vía <strong>SINCO ANN V3.0.0</strong> (Effect Training). No listado para Cube Baby Bass ni otras marcas."
      },
      {
        cls: "is-nam",
        title: "NAM (Neural Amp Modeler)",
        badgeCls: "is-7d",
        badge: "🔒 A los 7 días",
        desc: "Captura neural <strong>.nam v0.7.0 / 48 kHz</strong> (<strong>SlimmableContainer / WaveNet</strong>; Linear en Synth Bass) liberada en tu Área de Miembros a los 7 días.",
        pills: ["Plugin Neural Amp Modeler (DAW)", "Darkglass Anagram / Dimehead / HeadRush (ver variante)"],
        note: "En hardware, el soporte de <code>SlimmableContainer v0.7.0</code> depende de firmware y variante (no probado físicamente en cada equipo). Consulta la matriz inferior."
      }
    ],
    reviewsKicker: "Reseñas reales",
    reviewsTitle: "Quienes lo probaron notaron la diferencia.",
    reviewsIntro: "Opiniones reales de bajistas que ya usan TB-BASS IR en vivo y en estudio.",
    reviewsPlayBtn: "Ver clips reales (0:35)",
    reviewsAudioLabel: "🔊 Audios y mensajes reales de clientes",
    fbVideoSrc: "/videos/premium/feedbacks-reais-es.mp4",
    mediaAudioLabel: "Audio",
    mediaCcLabel: "CC",
    mediaCcOff: "No",
    mediaOrigAudio: "Original PT",
    mediaFbAudioNote: "Audio doblado • Efectos y música originales",
    reviewsStackLabel: "↗ Toca para ampliar las capturas originales",
    reviewsOrigin: "Citas traducidas de reseñas verificadas (capturas originales en portugués).",
    quotes: [
      { text: "“Espectacular — ojalá suene así también en mi Cort 🙌”", who: "~ Nascimento", tag: "Soporte IR" },
      { text: "“Brutal el timbre, perfecto. Felicidades a Silas y Elbs.”", who: "~ wyll 🎸", tag: "Sadowsky Metroline" },
      { text: "“Excelente.”", who: "~ Jefferson", tag: "Soporte IR" },
      { text: "“Acabo de probarlo, ¡suena increíble! Ahora puedo ecualizar a mi gusto sin barro.”", who: "~ Jaime Néo", tag: "Fender Ultra II" },
      { text: "“Lo cargué en mi Jazz Bass — qué pegada, timbre idéntico, tiembla todo aquí!”", who: "~ Davidson Soares", tag: "Fender Ultra II" }
    ],
    demoKicker: "COMPARATIVA EN VIDEO",
    demoTitle: "Elige por carácter. Encuentra el timbre ideal para tu bajo.",
    demoSub: "Escucha los IRs <strong>Music Man</strong>, <strong>MTD</strong> y <strong>Fender 78</strong> lado a lado. Usa auriculares para apreciar el detalle en graves.",
    demoPlay: "Reproducir video",
    demoVideoSrc: "/videos/premium/criativo-1-es.mp4",
    demoPanelTitle: "3 timbres tocados en la demo",
    demoPanelDesc: "Haz clic en cualquier modelo para ir directo a su ficha en el catálogo.",
    demoItems: [
      { id: "music-man", title: "Music Man IR", tag: "Punch agresivo y slap definido" },
      { id: "mtd", title: "MTD 535-24 IR", tag: "Dinámica boutique y medios orgánicos" },
      { id: "fender-1978", title: "Fender 1978 IR", tag: "Graves vintage cálidos y brillo clásico" }
    ],
    demoGo: "Ver ficha →",
    demoCompareLabel: "Escucha también los 20 timbres (10s) en el mismo groove",
    demoAllModalBtn: "Comparar los 20 timbres en el mismo groove",
    demoAllBtn: "Ver los 20 timbres",
    navKicker: "ENCUÉNTRALO MÁS RÁPIDO",
    navTitle: "¿Qué carácter de bajo estás buscando?",
    searchLabel: "Buscar IR por bajo o marca",
    searchPlaceholder: "Buscar bajo o marca (ej.: Fender, Sadowsky, Fodera, MTD)...",
    filterAll: "Todos",
    filterVintage: "Vintage",
    filterModern: "Modernos",
    filterHiFi: "Hi-Fi",
    filterPunch: "Punch / Slap",
    priceBanner: "Todos los precios están expresados en <strong>USD</strong>. El checkout acepta Tarjetas internacionales, <strong>PayPal</strong> y <strong>Apple Pay</strong> (y medios locales según tu país). Cualquier impuesto digital local se muestra antes de pagar.",
    emptyTitle: "No se encontraron timbres para esa búsqueda",
    emptyCopy: "Prueba con otro modelo o limpia los filtros para ver los 20 bajos.",
    emptyBtn: "Mostrar todos los timbres",
    faqTitle: "Preguntas Frecuentes",
    faqs: [
      {
        q: "¿Qué es un Impulse Response (IR) para bajo?",
        a: "Es una captura acústica de alta resolución (WAV 24-bit) que recrea la respuesta de bajos y pantallas de referencia directamente en tu pedalera o DAW."
      },
      {
        q: "¿Con qué pedaleras y plugins funciona?",
        a: "WAV IR (.wav mono 24-bit / 48 kHz, liberación inmediata): equipos con IR Loader como M-VAVE Tank-B, MK-300, MK-20, Cuvave Cube Baby Bass, Darkglass Anagram, Dimehead NAM Player, HeadRush Prime / Core / Flex Prime, MOD Dwarf, Two Notes OPUS, Hotone Ampero / Ampero II, Valeton GP-200, Sonicake Pocket Master, Mooer GE150 / GE200 / GE250 / GE300, Line 6 Helix / HX Stomp, Boss GT-1000 / GT-1000CORE / GX-100, Zoom B6 y plugins IR Loader VST/AU. Equipos 44.1 kHz requieren conversión. AM4Data (a los 7 días): formato propietario M-VAVE para Tank-B, MK-300 y MK-20 con firmware AM4 compatible (M-UPGRADE-NTFS / M-EFCS; conversión vía SINCO ANN V3.0.0). NAM (.nam v0.7.0 / 48 kHz SlimmableContainer/WaveNet, a los 7 días): plugin oficial gratuito Neural Amp Modeler (DAW); en hardware, confirma firmware y variante aceptada (no probado físicamente en cada modelo).",
        items: [
          "<strong>WAV IR (.wav mono 24-bit / 48 kHz — liberación inmediata):</strong> equipos con IR Loader como M-VAVE Tank-B, MK-300, MK-20, Cuvave Cube Baby Bass, Darkglass Anagram, Dimehead NAM Player, HeadRush Prime / Core / Flex Prime, MOD Dwarf, Two Notes OPUS, Hotone Ampero / Ampero II, Valeton GP-200, Sonicake Pocket Master, Mooer GE150 / GE200 / GE250 / GE300, Line 6 Helix / HX Stomp, Boss GT-1000 / GT-1000CORE / GX-100, Zoom B6 y plugins IR Loader VST/AU. Equipos de 44.1 kHz requieren conversión en el editor o conversor WAV.",
          "<strong>AM4Data (.am4Data — a los 7 días):</strong> formato propietario M-VAVE (cabecera AM4\\0) para <strong>M-VAVE Tank-B</strong>, <strong>MK-300</strong> y <strong>MK-20</strong> con <strong>firmware AM4 compatible</strong> (<strong>M-UPGRADE-NTFS</strong> / <strong>M-EFCS</strong>; conversión/entrenamiento vía <strong>SINCO ANN V3.0.0</strong>). No listado para Cube Baby Bass ni otras marcas.",
          "<strong>NAM (.nam v0.7.0 / 48 kHz SlimmableContainer/WaveNet — a los 7 días):</strong> soportado por el plugin oficial gratuito <strong>Neural Amp Modeler</strong> (DAW/ordenador). En hardware NAM (Darkglass Anagram, Dimehead, HeadRush Prime/Core/Flex Prime, MOD Dwarf, Hotone Ampero II, M-VAVE AM4/NAM A2) o conversión (Valeton SnapTone, Sonicake Clone), confirma firmware y variante antes de importar."
        ]
      },
      {
        q: "¿Cómo recibo los archivos?",
        a: "Inmediatamente después de confirmar tu pago con Tarjeta, PayPal o Apple Pay, recibes tu archivo WAV 24-bit por correo y en el Área de Miembros de Cakto. Los formatos AM4Data y NAM se desbloquean automáticamente a los 7 días."
      },
      {
        q: "¿En qué idioma están las video-clases?",
        a: "Los tutoriales en video del Área de Miembros tienen audio en portugués con resaltados visuales claros en pantalla e instrucciones escritas de apoyo en inglés."
      },
      {
        q: "¿Ofrecen soporte tras la compra?",
        a: "Sí — contáctanos directo por WhatsApp Oficial si necesitas ayuda para importar los archivos o ajustar el timbre a tu bajo y cuerdas."
      }
    ],
    supportKicker: "Soporte posventa y garantía",
    supportTitle: "Atención directa por WhatsApp Oficial hasta lograr tu timbre.",
    supportLead: "¿Compraste en los canales oficiales TB-BASS IR? Cuentas con orientación técnica para cargar y ajustar los archivos en tu equipo, además de nuestra garantía de reembolso de 7 días.",
    supportCards: [
      { title: "En qué ayudamos", body: "Guía paso a paso de carga (M-EFCS, CubeSuite o IR Loader), acceso al Área de Miembros y ajustes básicos para adaptar el timbre a tu bajo." },
      { title: "Plazo y garantía", body: "Respuesta por WhatsApp Oficial en hasta <strong>24 horas hábiles</strong>. Garantía de <strong>reembolso total de 7 días</strong> sin comisiones según nuestra <a href=\"/politica-de-devolucao/\" style=\"color:#86efac;text-decoration:underline;\">Política de Reembolso</a>." },
      { title: "Condiciones importantes", body: "Para mayor fidelidad frente a la demo, recomendamos <strong>cuerdas nuevas o seminuevas</strong>. Soporte y actualizaciones aplican solo a compras en canales oficiales." }
    ],
    supportWaAnchor: "Ir a WhatsApp Oficial ↓",
    supportPolicyBtn: "Ver Política de Reembolso (7 días)",
    footerPromoNote: "Descuento automático en USD: 2 IRs = 10% OFF · 3 IRs = 20% OFF · 4+ IRs = 30% de descuento en el total.",
    footerBundleLink: "Arma tu Pack (4+ IRs = 30% OFF)",
    footerDesc: "Impulse Responses digitales (WAV 24-bit / 48 kHz mono) con entrega inmediata por correo; archivos AM4Data (M-VAVE AM4) y modelos NAM (v0.7.0 / 48 kHz) liberados a los 7 días en el Área de Miembros de Cakto.",
    footerNav: "Navegación",
    footerCatalog: "Catálogo de Timbres",
    footerDemo: "Comparativa en Video",
    footerSupportTitle: "Soporte y Políticas",
    footerSupportLabel: "Soporte:",
    footerWa: "WhatsApp Oficial",
    footerRefund: "Política de Reembolso",
    footerPrivacy: "Política de Privacidad",
    footerTerms: "Términos de Uso",
    footerRights: "© TB-BASS IR — Todos los derechos reservados.",
    footerProc: "Pago seguro en USD y entrega vía Cakto",
    footerLegal: "<b>Aviso Legal:</b> <b>TB-BASS IR</b> comercializa exclusivamente <b>archivos digitales en formatos IR (.WAV mono 24-bit / 48 kHz), AM4Data (.am4Data — formato propietario M-VAVE AM4) y NAM (.nam v0.7.0 / 48 kHz — Neural Amp Modeler)</b>. No vendemos instrumentos musicales físicos. Se recomienda usar cuerdas nuevas o seminuevas. Queda prohibida la reventa o distribución no autorizada.",
    waAria: "Abrir soporte oficial en WhatsApp",
    stageAlts: [
      "Bajo de 5 cuerdas conectado a pedalera con onda TB-BASS IR",
      "Fender Ultra II Jazz Bass",
      "Sadowsky Metroline Bass",
      "Yamaha TRB JP2 John Patitucci"
    ],
    stageNames: ["BAJO + PEDALERA", "FENDER ULTRA II", "SADOWSKY METROLINE", "YAMAHA TRB JP2"],
    stageRanks: ["⚡ SEÑAL DE ESTUDIO → PEDALERA", "🔥 #1 MÁS VENDIDO", "🔥 #2 MÁS VENDIDO", "🔥 #3 MÁS VENDIDO"],
    schemaName: "TB-BASS IR — Catálogo Internacional USD",
    schemaItems: [
      { pos: 1, name: "Fender Ultra 2 IR", price: "15.90", img: "fender-ultra-2.jpg", sku: "TBBASS-USD-FENDER-ULTRA2", url: "https://pay.cakto.com.br/xt9fy3s" },
      { pos: 2, name: "Sadowsky Metroline Jazz IR", price: "10.90", img: "sadowsky-metroline.jpg", sku: "TBBASS-USD-SADOWSKY-METRO", url: "https://pay.cakto.com.br/pfw8r6u" },
      { pos: 3, name: "TRB JP2 IR", price: "18.90", img: "trb-jp2.jpg", sku: "TBBASS-USD-TRB-JP2", url: "https://pay.cakto.com.br/7mvfuyw" }
    ]
  },
  "pt-pt": {
    htmlLang: "pt-PT",
    ogLocale: "pt_PT",
    title: "Impulse Responses para Baixo (WAV 24-bit, AM4Data e NAM) | TB-BASS IR",
    desc: "IRs de estúdio para baixo compatíveis com M-VAVE Tank-B, Cuvave Cube Baby Bass, Mooer, Ampero, Boss, Zoom B6 e plugins. Pagamento seguro em USD com Cartão, PayPal e Apple Pay (convertido para EUR no checkout).",
    canonical: "https://tbbassir.com.br/pt-pt/",
    topStrip: "<strong>EDIÇÃO PORTUGAL • PAGAMENTO EM USD</strong> <span>2 IRs = 10% · 3 IRs = 20% · 4+ IRs = 30% OFF no total • Cartão, PayPal e Apple Pay</span>",
    navAria: "Navegação principal",
    navHome: "Início",
    navReviews: "Opiniões",
    navDemo: "Demo",
    navTones: "Timbres",
    navFaq: "Perguntas",
    navCta: "Ver Loja",
    cartLabel: "Carrinho",
    menuAria: "Abrir menu",
    kitTag: "PACK PERSONALIZADO • DESCONTO AUTOMÁTICO",
    kitHeadline: "Constrói o teu pack livre: até 30% OFF",
    kitSubcopy: "Sem combos fechados: escolhe 2 IRs (10% OFF), 3 IRs (20% OFF) ou 4+ IRs (30% de desconto no total) automaticamente no teu carrinho em USD.",
    kitTiers: [
      { tier: 2, count: "2 IRs", state: "Automático", pct: "10% OFF", title: "Duo de Palco", desc: "Alterna entre dois baixos clássicos na mesma pedaleira." },
      { tier: 3, count: "3 IRs", state: "Automático", pct: "20% OFF", title: "Set Versátil", desc: "Cobre vintage, moderno e slap com poupança progressiva." },
      { tier: 4, count: "4+ IRs", state: "Melhor Valor", pct: "30% OFF", title: "Pack Pro", desc: "A partir de 4 IRs ganhas 30% de desconto no total e pagas a taxa fixa da plataforma uma só vez." }
    ],
    kitMeterFallback: "O teu pack: 0 de 4 IRs • Escolhe 2 IRs e ganha 10%, 3 IRs e ganha 20%, ou 4+ IRs e ganha 30% de desconto no total.",
    kitQuickFill: "⚡ Testar 4 mais vendidos (ver 30% OFF)",
    kitCta: "Escolher os meus IRs abaixo ↓",
    kitPayNote: "Pagamento em USD via Cartão internacional, PayPal ou Apple Pay — o checkout da Cakto converte automaticamente para EUR em Portugal. WAV 24-bit imediato; AM4Data e NAM em 7 dias.",
    cartTitle: "O Teu Carrinho de IRs (USD)",
    cartClose: "Fechar",
    cartSubtotal: "Subtotal",
    cartTotal: "Total",
    cartClear: "Limpar carrinho",
    cartStickyView: "Ver carrinho",
    cartStickyGo: "Finalizar",
    cartNote: "Aceitamos Cartão, PayPal e Apple Pay em USD (mostrado em EUR para Portugal no checkout). Qualquer IVA local é apresentado antes de pagar. WAV 24-bit imediato; AM4Data e NAM em 7 dias.",
    kicker: "TB-BASS IR • WAV 24-BIT • AM4DATA • NAM",
    h1: "Timbres de baixo boutique direto na tua pedaleira.",
    heroCopy: "Capturas de 20 baixos de referência em WAV 24-bit / 48 kHz, AM4Data (M-VAVE AM4) e NAM (v0.7.0 / 48 kHz). Leva o som de estúdio diretamente para a tua pedaleira ou DAW.",
    feats: [
      "WAV 24-bit / 48 kHz mono, AM4Data (M-VAVE AM4) e capturas NAM v0.7.0",
      "WAV IR para pedaleiras com IR; AM4Data para M-VAVE AM4 FW; NAM para DAW / hosts compatíveis",
      "Transferência imediata de .WAV 24-bit; AM4Data e NAM desbloqueiam em 7 dias na Cakto"
    ],
    ctaPrimary: "Explorar Timbres",
    ctaSecondary: '<span aria-hidden="true">▶</span> Ouvir os timbres',
    socialProof: "<strong>Baixistas verificados</strong> • Opiniões e capturas reais de clientes ativos →",
    stageRank: "⚡ SINAL DE ESTÚDIO → PEDALEIRA",
    stageName: "BAIXO + PEDALEIRA",
    trust: [
      "WAV 24-bit, AM4Data e NAM",
      "Entrega digital imediata",
      "Cartão, PayPal e Apple Pay",
      "Apoio por WhatsApp"
    ],
    devicesTitle: "COMPATIBILIDADE POR FORMATO, MODELO E PRAZO DE LIBERTAÇÃO",
    compatCards: [
      {
        cls: "is-wav",
        title: "WAV IR (.wav 24-bit / 48 kHz)",
        badgeCls: "is-now",
        badge: "⚡ Libertação imediata",
        desc: "Ficheiro universal mono de 24-bit / 48 kHz (PCM/Extensible) para pedaleiras com IR Loader e plugins VST/AU. Equipamentos de 44.1 kHz requerem conversão no editor ou conversor WAV.",
        pills: [
          "M-VAVE Tank-B", "M-VAVE MK-300", "M-VAVE MK-20", "Cuvave Cube Baby Bass",
          "Darkglass Anagram", "Dimehead NAM Player", "HeadRush Prime", "Two Notes OPUS",
          "Mooer GE150 / GE200 / GE250 / GE300", "Hotone Ampero / Ampero II",
          "Valeton GP-200", "Line 6 Helix / HX Stomp", "Boss GT-1000 / GX-100", "Zoom B6"
        ],
        note: "Cube Baby Bass usa CubeSuite (legado USB) ou Midi Suite. Consulta os requisitos exatos na matriz abaixo."
      },
      {
        cls: "is-am4",
        title: "AM4Data (formato M-VAVE)",
        badgeCls: "is-7d",
        badge: "🔒 Após 7 dias",
        desc: "Ficheiro proprietário <strong>.am4Data</strong> (cabeçalho <code>AM4\\0</code>, 7.868 bytes) libertado na tua Área de Membros após 7 dias. A documentação oficial M-VAVE lista firmware AM4 (<strong>M-UPGRADE-NTFS</strong>) para <strong>Tank-B</strong>, <strong>MK-300</strong> e <strong>MK-20</strong>.",
        pills: ["M-VAVE Tank-B / Tank-Bv2", "M-VAVE MK-300", "M-VAVE MK-20 / MK-20 V2"],
        note: "Requer firmware AM4 compatível (confirma a versão instalada). Gestão via <strong>M-EFCS</strong>; conversão/treino via <strong>SINCO ANN V3.0.0</strong> (Effect Training). Não listado para Cube Baby Bass nem outras marcas."
      },
      {
        cls: "is-nam",
        title: "NAM (Neural Amp Modeler)",
        badgeCls: "is-7d",
        badge: "🔒 Após 7 dias",
        desc: "Captura neural <strong>.nam v0.7.0 / 48 kHz</strong> (<strong>SlimmableContainer / WaveNet</strong>; Linear em Synth Bass) libertada na tua Área de Membros após 7 dias.",
        pills: ["Plugin Neural Amp Modeler (DAW)", "Darkglass Anagram / Dimehead / HeadRush (ver variante)"],
        note: "Em hardware, o suporte a <code>SlimmableContainer v0.7.0</code> depende de firmware e variante (não testado fisicamente em todos os modelos). Consulta a matriz abaixo."
      }
    ],
    reviewsKicker: "Opiniões reais",
    reviewsTitle: "Quem testou notou logo a diferença.",
    reviewsIntro: "Feedback real de baixistas que já usam TB-BASS IR ao vivo e em estúdio.",
    reviewsPlayBtn: "Ver clips reais (0:35)",
    reviewsAudioLabel: "🔊 Áudios e mensagens reais de clientes",
    fbVideoSrc: "/videos/premium/feedbacks-reais.mp4",
    mediaAudioLabel: "Áudio",
    mediaCcLabel: "CC",
    mediaCcOff: "Não",
    mediaOrigAudio: "Original PT",
    mediaFbAudioNote: "Áudio original em português • Legendas disponíveis",
    reviewsStackLabel: "↗ Toca para ampliar as capturas originais",
    reviewsOrigin: "Opiniões reais de clientes (capturas originais em português).",
    quotes: [
      { text: "“Espetacular — espero que soe assim também no meu Cort 🙌”", who: "~ Nascimento", tag: "Suporte IR" },
      { text: "“Brutal o timbre, perfeito. Parabéns ao Silas e ao Elbs.”", who: "~ wyll 🎸", tag: "Sadowsky Metroline" },
      { text: "“Excelente.”", who: "~ Jefferson", tag: "Suporte IR" },
      { text: "“Acabei de testar, soa incrível! Agora consigo equalizar ao meu gosto sem embolar.”", who: "~ Jaime Néo", tag: "Fender Ultra II" },
      { text: "“Carreguei no meu Jazz Bass — grande punch, timbre no ponto, abana a sala toda!”", who: "~ Davidson Soares", tag: "Fender Ultra II" }
    ],
    demoKicker: "COMPARAÇÃO EM VÍDEO",
    demoTitle: "Escolhe por carácter. Encontra o timbre certo para o teu baixo.",
    demoSub: "Ouve os IRs <strong>Music Man</strong>, <strong>MTD</strong> e <strong>Fender 78</strong> lado a lado. Usa auscultadores para ouvir o detalhe nos graves.",
    demoPlay: "Reproduzir vídeo",
    demoVideoSrc: "/videos/premium/criativo-1.mp4",
    demoPanelTitle: "3 timbres tocados na demo",
    demoPanelDesc: "Clica em qualquer modelo para saltar diretamente para a ficha no catálogo.",
    demoItems: [
      { id: "music-man", title: "Music Man IR", tag: "Punch agressivo e slap definido" },
      { id: "mtd", title: "MTD 535-24 IR", tag: "Dinâmica boutique e médios orgânicos" },
      { id: "fender-1978", title: "Fender 1978 IR", tag: "Graves vintage quentes e brilho clássico" }
    ],
    demoGo: "Ver ficha →",
    demoCompareLabel: "Ouve também os 20 timbres (10s) no mesmo groove",
    demoAllModalBtn: "Comparar os 20 timbres no mesmo groove",
    demoAllBtn: "Ver os 20 timbres",
    navKicker: "ENCONTRA MAIS RÁPIDO",
    navTitle: "Que carácter de baixo procuras?",
    searchLabel: "Pesquisar IR por baixo ou marca",
    searchPlaceholder: "Pesquisar baixo ou marca (ex.: Fender, Sadowsky, Fodera, MTD)...",
    filterAll: "Todos",
    filterVintage: "Vintage",
    filterModern: "Modernos",
    filterHiFi: "Hi-Fi",
    filterPunch: "Punch / Slap",
    priceBanner: "Preços apresentados em <strong>USD</strong>. No checkout, Portugal vê a conversão automática para <strong>EUR</strong> (exceto PayPal) e paga com Cartão internacional, <strong>PayPal</strong> ou <strong>Apple Pay</strong>. Qualquer IVA aplicável é mostrado antes de pagar.",
    emptyTitle: "Nenhum timbre encontrado para essa pesquisa",
    emptyCopy: "Experimenta outro modelo ou limpa os filtros para ver os 20 baixos.",
    emptyBtn: "Mostrar todos os timbres",
    faqTitle: "Perguntas Frequentes",
    faqs: [
      {
        q: "O que é um Impulse Response (IR) para baixo?",
        a: "É uma captura acústica de alta resolução (WAV 24-bit) que recria a resposta de baixos e colunas de referência diretamente na tua pedaleira ou DAW."
      },
      {
        q: "Com que pedaleiras e plugins funciona?",
        a: "WAV IR (.wav mono 24-bit / 48 kHz, libertação imediata): equipamentos com IR Loader como M-VAVE Tank-B, MK-300, MK-20, Cuvave Cube Baby Bass, Darkglass Anagram, Dimehead NAM Player, HeadRush Prime / Core / Flex Prime, MOD Dwarf, Two Notes OPUS, Hotone Ampero / Ampero II, Valeton GP-200, Sonicake Pocket Master, Mooer GE150 / GE200 / GE250 / GE300, Line 6 Helix / HX Stomp, Boss GT-1000 / GT-1000CORE / GX-100, Zoom B6 e plugins IR Loader VST/AU. Equipamentos de 44.1 kHz requerem conversão. AM4Data (após 7 dias): formato proprietário M-VAVE para Tank-B, MK-300 e MK-20 com firmware AM4 compatível (M-UPGRADE-NTFS / M-EFCS; conversão via SINCO ANN V3.0.0). NAM (.nam v0.7.0 / 48 kHz SlimmableContainer/WaveNet, após 7 dias): plugin oficial gratuito Neural Amp Modeler (DAW); em hardware, confirma firmware e variante aceite (não testado fisicamente em cada modelo).",
        items: [
          "<strong>WAV IR (.wav mono 24-bit / 48 kHz — libertação imediata):</strong> equipamentos com IR Loader como M-VAVE Tank-B, MK-300, MK-20, Cuvave Cube Baby Bass, Darkglass Anagram, Dimehead NAM Player, HeadRush Prime / Core / Flex Prime, MOD Dwarf, Two Notes OPUS, Hotone Ampero / Ampero II, Valeton GP-200, Sonicake Pocket Master, Mooer GE150 / GE200 / GE250 / GE300, Line 6 Helix / HX Stomp, Boss GT-1000 / GT-1000CORE / GX-100, Zoom B6 e plugins IR Loader VST/AU. Equipamentos de 44.1 kHz requerem conversão no editor ou conversor WAV.",
          "<strong>AM4Data (.am4Data — após 7 dias):</strong> formato proprietário M-VAVE (cabeçalho AM4\\0) para <strong>M-VAVE Tank-B</strong>, <strong>MK-300</strong> e <strong>MK-20</strong> com <strong>firmware AM4 compatível</strong> (<strong>M-UPGRADE-NTFS</strong> / <strong>M-EFCS</strong>; conversão/treino via <strong>SINCO ANN V3.0.0</strong>). Não listado para Cube Baby Bass nem outras marcas.",
          "<strong>NAM (.nam v0.7.0 / 48 kHz SlimmableContainer/WaveNet — após 7 dias):</strong> suportado pelo plugin oficial gratuito <strong>Neural Amp Modeler</strong> (DAW/computador). Em hardware NAM (Darkglass Anagram, Dimehead, HeadRush Prime/Core/Flex Prime, MOD Dwarf, Hotone Ampero II, M-VAVE AM4/NAM A2) ou conversão (Valeton SnapTone, Sonicake Clone), confirma firmware e variante antes de importar."
        ]
      },
      {
        q: "Como recebo os ficheiros?",
        a: "Logo após a confirmação do pagamento com Cartão, PayPal ou Apple Pay, recebes o teu ficheiro WAV 24-bit por email e na Área de Membros da Cakto. Os formatos AM4Data e NAM desbloqueiam automaticamente ao fim de 7 dias."
      },
      {
        q: "Em que idioma estão as videoaulas?",
        a: "As videoaulas passo a passo na Área de Membros estão em português, com destaques visuais claros no ecrã e guia escrito de apoio."
      },
      {
        q: "Têm apoio depois da compra?",
        a: "Sim — fala connosco diretamente no WhatsApp Oficial se precisares de ajuda para importar os ficheiros ou equilibrar o timbre no teu baixo."
      }
    ],
    supportKicker: "Apoio pós-compra e garantia",
    supportTitle: "Atendimento direto no WhatsApp Oficial até o timbre resultar.",
    supportLead: "Compraste pelos canais oficiais TB-BASS IR? Tens apoio técnico para carregar e ajustar os ficheiros na tua pedaleira, além da garantia de reembolso de 7 dias.",
    supportCards: [
      { title: "Em que ajudamos", body: "Passo a passo de carregamento (M-EFCS, CubeSuite ou IR Loader), acesso à Área de Membros e ajustes básicos para o teu baixo." },
      { title: "Prazo e garantia", body: "Resposta pelo WhatsApp Oficial em até <strong>24 horas úteis</strong>. Garantia de <strong>reembolso total de 7 dias</strong> sem taxas conforme a <a href=\"/politica-de-devolucao/\" style=\"color:#86efac;text-decoration:underline;\">Política de Reembolso</a>." },
      { title: "Condições importantes", body: "Para maior fidelidade ao som da demonstração, recomendamos <strong>cordas novas ou pouco usadas</strong>. Apoio e atualizações aplicam-se apenas a compras nos canais oficiais." }
    ],
    supportWaAnchor: "Ir para WhatsApp Oficial ↓",
    supportPolicyBtn: "Ver Política de Reembolso (7 dias)",
    footerPromoNote: "Desconto automático em USD: 2 IRs = 10% OFF · 3 IRs = 20% OFF · 4+ IRs = 30% de desconto no total.",
    footerBundleLink: "Monta o teu Pack (4+ IRs = 30% OFF)",
    footerDesc: "Impulse Responses digitais (WAV 24-bit / 48 kHz mono) entregues de imediato por email; ficheiros AM4Data (M-VAVE AM4) e modelos NAM (v0.7.0 / 48 kHz) desbloqueados ao fim de 7 dias na Área de Membros da Cakto.",
    footerNav: "Navegação",
    footerCatalog: "Catálogo de Timbres",
    footerDemo: "Comparação em Vídeo",
    footerSupportTitle: "Apoio e Políticas",
    footerSupportLabel: "Apoio:",
    footerWa: "WhatsApp Oficial",
    footerRefund: "Política de Reembolso",
    footerPrivacy: "Política de Privacidade",
    footerTerms: "Termos de Utilização",
    footerRights: "© TB-BASS IR — Todos os direitos reservados.",
    footerProc: "Pagamento seguro em USD e entrega via Cakto",
    footerLegal: "<b>Aviso Legal:</b> A <b>TB-BASS IR</b> comercializa exclusivamente <b>ficheiros digitais em formatos IR (.WAV mono 24-bit / 48 kHz), AM4Data (.am4Data — formato proprietário M-VAVE AM4) e NAM (.nam v0.7.0 / 48 kHz — Neural Amp Modeler)</b>. Não vendemos instrumentos musicais físicos. Recomenda-se o uso de cordas novas ou pouco usadas. É proibida a revenda ou partilha não autorizada.",
    waAria: "Abrir apoio oficial no WhatsApp",
    stageAlts: [
      "Baixo de 5 cordas ligado a pedaleira com onda TB-BASS IR",
      "Fender Ultra II Jazz Bass",
      "Sadowsky Metroline Bass",
      "Yamaha TRB JP2 John Patitucci"
    ],
    stageNames: ["BAIXO + PEDALEIRA", "FENDER ULTRA II", "SADOWSKY METROLINE", "YAMAHA TRB JP2"],
    stageRanks: ["⚡ SINAL DE ESTÚDIO → PEDALEIRA", "🔥 #1 MAIS VENDIDO", "🔥 #2 MAIS VENDIDO", "🔥 #3 MAIS VENDIDO"],
    schemaName: "TB-BASS IR — Catálogo Portugal USD",
    schemaItems: [
      { pos: 1, name: "Fender Ultra 2 IR", price: "15.90", img: "fender-ultra-2.jpg", sku: "TBBASS-USD-FENDER-ULTRA2", url: "https://pay.cakto.com.br/xt9fy3s" },
      { pos: 2, name: "Sadowsky Metroline Jazz IR", price: "10.90", img: "sadowsky-metroline.jpg", sku: "TBBASS-USD-SADOWSKY-METRO", url: "https://pay.cakto.com.br/pfw8r6u" },
      { pos: 3, name: "TRB JP2 IR", price: "18.90", img: "trb-jp2.jpg", sku: "TBBASS-USD-TRB-JP2", url: "https://pay.cakto.com.br/7mvfuyw" }
    ]
  }
};

function renderPage(localeKey) {
  const t = LOCALES[localeKey];
  const itemList = JSON.stringify({
    "@context": "https://schema.org",
    "@type": "ItemList",
    name: t.schemaName,
    itemListElement: t.schemaItems.map((it) => ({
      "@type": "Product",
      position: it.pos,
      name: it.name,
      image: `https://tbbassir.com.br/assets/instruments/studio-v2/${it.img}`,
      brand: { "@type": "Brand", name: "TB-BASS IR" },
      sku: it.sku,
      offers: {
        "@type": "Offer",
        price: it.price,
        priceCurrency: "USD",
        availability: "https://schema.org/InStock",
        url: it.url
      }
    }))
  });

  const faqSchema = JSON.stringify({
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: t.faqs.map((f) => ({
      "@type": "Question",
      name: f.q,
      acceptedAnswer: { "@type": "Answer", text: f.a }
    }))
  });

  const langSwitcher = `
    <div class="tb-intl-lang-switch" role="group" aria-label="Language">
      <a class="tb-intl-lang-link${localeKey === "en" ? " is-active" : ""}" href="/en/" data-set-lang="en"${localeKey === "en" ? ' aria-current="true"' : ""}>EN</a>
      <a class="tb-intl-lang-link${localeKey === "es" ? " is-active" : ""}" href="/es/" data-set-lang="es"${localeKey === "es" ? ' aria-current="true"' : ""}>ES</a>
      <a class="tb-intl-lang-link${localeKey === "pt-pt" ? " is-active" : ""}" href="/pt-pt/" data-set-lang="pt-pt"${localeKey === "pt-pt" ? ' aria-current="true"' : ""}>PT</a>
    </div>`;

  const topBassesJson = JSON.stringify([
    { name: t.stageNames[0], rank: t.stageRanks[0], img: "/baixo-pedaleira-hero.jpg", alt: t.stageAlts[0] },
    { name: t.stageNames[1], rank: t.stageRanks[1], img: "/assets/instruments/studio-v2/fender-ultra-2.jpg", alt: t.stageAlts[1] },
    { name: t.stageNames[2], rank: t.stageRanks[2], img: "/assets/instruments/studio-v2/sadowsky-metroline.jpg", alt: t.stageAlts[2] },
    { name: t.stageNames[3], rank: t.stageRanks[3], img: "/assets/instruments/studio-v2/trb-jp2.jpg", alt: t.stageAlts[3] }
  ]);

  return `<!DOCTYPE html>
<html lang="${t.htmlLang}">
<head>
  <meta charset="UTF-8">
  <title>${t.title}</title>
  <meta name="description" content="${t.desc}">
  <meta name="robots" content="index,follow,max-image-preview:large,max-snippet:-1,max-video-preview:-1">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <link rel="canonical" href="${t.canonical}">
  <link rel="alternate" hreflang="en" href="https://tbbassir.com.br/en/">
  <link rel="alternate" hreflang="es" href="https://tbbassir.com.br/es/">
  <link rel="alternate" hreflang="pt-PT" href="https://tbbassir.com.br/pt-pt/">
  <link rel="alternate" hreflang="x-default" href="https://tbbassir.com.br/en/">
  <link rel="icon" href="/logo.png">
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Outfit:wght@600;700;800;900&family=Plus+Jakarta+Sans:wght@400;500;600;700;800&family=JetBrains+Mono:wght@500;700;800&display=swap">
  <meta property="og:type" content="website">
  <meta property="og:locale" content="${t.ogLocale}">
  <meta property="og:site_name" content="TB-BASS IR">
  <meta property="og:title" content="${t.title}">
  <meta property="og:description" content="${t.desc}">
  <meta property="og:url" content="${t.canonical}">
  <meta property="og:image" content="https://tbbassir.com.br/bg-hero.jpg">
  <meta name="twitter:card" content="summary_large_image">
  <script type="application/ld+json">${itemList}</script>
  <script type="application/ld+json">${faqSchema}</script>

  <!-- Google Tag (GA4 + Google Ads) -->
  <script async src="https://www.googletagmanager.com/gtag/js?id=G-FNRVG1V5MC"></script>
  <script>
    window.dataLayer = window.dataLayer || [];
    function gtag(){dataLayer.push(arguments);}
    gtag('js', new Date());
    gtag('config', 'G-FNRVG1V5MC');
    gtag('config', 'AW-18480330357');
  </script>

  <!-- Meta Pixel Code -->
  <script>
  !function(f,b,e,v,n,t,s)
  {if(f.fbq)return;n=f.fbq=function(){n.callMethod?
  n.callMethod.apply(n,arguments):n.queue.push(arguments)};
  if(!f._fbq)f._fbq=n;n.push=n;n.loaded=!0;n.version='2.0';
  n.queue=[];t=b.createElement(e);t.async=!0;
  t.src=v;s=b.getElementsByTagName(e)[0];
  s.parentNode.insertBefore(t,s)}(window, document,'script',
  'https://connect.facebook.net/en_US/fbevents.js');
  fbq('init', '3042810826051489');
  fbq('track', 'PageView');
  fbq('track', 'ViewContent');
  </script>
  <style>${sharedCss}${INTL_EXTRA_CSS}</style>
</head>
<body>
<div class="bg-layer"></div>

<div class="tb-top-strip-intl">${t.topStrip}</div>

<header class="tb-site-nav" aria-label="${t.navAria}">
  <div class="tb-nav-inner">
    <a class="tb-site-brand" href="#conversionHero" aria-label="TB-BASS IR"><em class="tb-brand-mark" aria-hidden="true" style="font-style:normal;"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><line x1="4" y1="10" x2="4" y2="14"/><line x1="9" y1="6" x2="9" y2="18"/><line x1="14" y1="3" x2="14" y2="21"/><line x1="19" y1="8" x2="19" y2="16"/></svg></em>TB-BASS <span>IR</span></a>
    <nav class="tb-site-links" aria-label="${t.navAria}">
      <a href="#conversionHero">${t.navHome}</a>
      <a href="#feedbacks-reais">${t.navReviews}</a>
      <a href="#video-demo">${t.navDemo}</a>
      <a href="#toneNavigator">${t.navTones}</a>
      <a href="#faq">${t.navFaq}</a>
    </nav>
    <div class="tb-nav-actions">
      ${langSwitcher}
      <button type="button" id="tbCartHeaderBtn" class="tb-cart-header-btn" aria-label="${t.cartLabel} (0)" aria-controls="tbCartDialog">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <circle cx="9" cy="21" r="1"/><circle cx="20" cy="21" r="1"/><path d="M1 1h4l2.68 13.39a2 2 0 0 0 2 1.61h9.72a2 2 0 0 0 2-1.61L23 6H6"/>
        </svg>
        <span class="tb-cart-label">${t.cartLabel}</span>
        <span id="tbCartCount" class="tb-cart-badge">0</span>
      </button>
      <a class="tb-site-cta" href="#produtos">${t.navCta}</a>
      <button type="button" id="tbMobileMenuBtn" class="tb-mobile-menu-btn" aria-expanded="false" aria-controls="tbMobileDrawer" aria-label="${t.menuAria}">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true">
          <line x1="3" y1="6" x2="21" y2="6"/><line x1="3" y1="12" x2="21" y2="12"/><line x1="3" y1="18" x2="21" y2="18"/>
        </svg>
      </button>
    </div>
  </div>
  <nav id="tbMobileDrawer" class="tb-mobile-drawer" aria-label="${t.menuAria}" hidden>
    <a href="#conversionHero">${t.navHome}</a>
    <a href="#feedbacks-reais">${t.navReviews}</a>
    <a href="#video-demo">${t.navDemo}</a>
    <a href="#toneNavigator">${t.navTones}</a>
    <a href="#faq">${t.navFaq}</a>
    <a href="#produtos">${t.navCta}</a>
  </nav>
</header>
<script>
(()=>{
  const btn = document.getElementById('tbMobileMenuBtn');
  const drawer = document.getElementById('tbMobileDrawer');
  if(!btn || !drawer) return;
  const setOpen = open => {
    btn.setAttribute('aria-expanded', String(open));
    drawer.classList.toggle('open', open);
    drawer.hidden = !open;
  };
  btn.addEventListener('click', () => setOpen(btn.getAttribute('aria-expanded') !== 'true'));
  drawer.querySelectorAll('a').forEach(a => a.addEventListener('click', () => setOpen(false)));
  document.addEventListener('keydown', e => { if(e.key === 'Escape') setOpen(false); });
  window.addEventListener('resize', () => { if(window.innerWidth > 768) setOpen(false); });
})();
</script>

<section id="conversionHero" class="conversion-shell">
  <div class="conversion-left">
    <span class="conversion-kicker">${t.kicker}</span>
    <h1>${t.h1}</h1>
    <p class="conversion-copy">${t.heroCopy}</p>
    <div class="hero-feature-list">
      ${t.feats.map((f) => `<div class="hero-feature-item"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#ff9a3c" stroke-width="2.5"><polyline points="20 6 9 17 4 12"/></svg><span>${f}</span></div>`).join("")}
    </div>
    <div class="conversion-actions">
      <a class="conversion-primary" href="#produtos">${t.ctaPrimary}</a>
      <a class="conversion-secondary" href="#video-demo">${t.ctaSecondary}</a>
    </div>
    <div class="social-proof">
      <a href="#feedbacks-reais" style="color:inherit;text-decoration:none;">${t.socialProof}</a>
    </div>
  </div>
  <div class="conversion-right">
    <div class="stage-card" id="heroStageCard">
      <div class="stage-rank-badge" id="heroStageRank">${t.stageRank}</div>
      <div class="gear-bass-wrap">
        <img src="/baixo-pedaleira-hero.jpg" alt="${t.stageAlts[0]}" class="gear-bass" id="heroStageImg" width="1344" height="756" fetchpriority="high">
      </div>
      <div class="gear-pedal-badge">
        <div style="display:flex;align-items:center;gap:10px;">
          <div class="pedal-led"></div>
          <span style="font-weight:800;letter-spacing:0.5px;color:#fff;" id="heroStageName">${t.stageName}</span>
        </div>
        <span style="color:var(--accent);font-weight:800;font-size:12px;">WAV 24-BIT • AM4Data • NAM</span>
      </div>
      <div class="stage-indicators">
        <button type="button" class="stage-dot active" onclick="switchStage(0)" aria-label="${t.stageAlts[0]}"></button>
        <button type="button" class="stage-dot" onclick="switchStage(1)" aria-label="${t.stageAlts[1]}"></button>
        <button type="button" class="stage-dot" onclick="switchStage(2)" aria-label="${t.stageAlts[2]}"></button>
        <button type="button" class="stage-dot" onclick="switchStage(3)" aria-label="${t.stageAlts[3]}"></button>
      </div>
    </div>
  </div>
</section>

<div id="conversionTrust" class="conversion-trust">
  ${t.trust.map((x) => `<span>${x}</span>`).join("")}
</div>

<div class="devices-strip" aria-labelledby="tbCompatTitle">
  <details class="tb-compat-accordion tb-compat-formats-accordion">
    <summary class="tb-compat-summary">
      <span id="tbCompatTitle" class="tb-compat-summary-title">${t.devicesTitle}</span>
      <span class="tb-compat-chevron" aria-hidden="true"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg></span>
    </summary>
    <div class="tb-compat-accordion-body">
      <div class="tb-compat-grid">
    ${t.compatCards.map((c) => `<article class="tb-compat-card ${c.cls}">
      <div class="tb-compat-head">
        <h3>${c.title}</h3>
        <span class="tb-compat-release ${c.badgeCls}">${c.badge}</span>
      </div>
      <p class="tb-compat-desc">${c.desc}</p>
      <div class="device-tags">
        ${c.pills.map((p) => `<span class="device-pill">${p}</span>`).join("\n        ")}
      </div>
      <p class="tb-compat-note">${c.note}</p>
    </article>`).join("\n    ")}
      </div>
    </div>
  </details>
  ${renderCompatMatrixHtml(localeKey)}
</div>

<section id="feedbacks-reais" class="tb-feedbacks" aria-labelledby="tbFeedbacksTitle">
  <span class="tb-feedbacks-kicker">${t.reviewsKicker}</span>
  <h2 id="tbFeedbacksTitle">${t.reviewsTitle}</h2>
  <p class="tb-feedbacks-intro">${t.reviewsIntro}</p>
  <div class="tb-feedbacks-showcase">
    <div class="tb-feedback-video-col">
      <div class="tb-sales-video-stage tb-feedback-video-stage">
        <div class="tb-sales-video-frame" id="tbFeedbackVideoFrame">
          <video id="tbFeedbackVideo" class="tb-sales-video-player" controls playsinline preload="metadata" crossorigin="anonymous" poster="/videos/premium/feedbacks-reais-poster.jpg" src="${t.fbVideoSrc}" width="720" height="1280" aria-label="${t.reviewsAudioLabel}">
            <track id="tbFbTrackEn" kind="subtitles" srclang="en" label="English" src="/videos/premium/feedbacks-reais-en.vtt">
            <track id="tbFbTrackEs" kind="subtitles" srclang="es" label="Español" src="/videos/premium/feedbacks-reais-es.vtt">
          </video>
          <button type="button" class="tb-sales-video-play" id="tbFeedbackVideoPlay">${t.reviewsPlayBtn}</button>
        </div>
        <div class="tb-media-controls" role="group" aria-label="${t.mediaAudioLabel} / ${t.mediaCcLabel}">
          <div class="tb-media-group">
            <span class="tb-media-label">${t.mediaAudioLabel}:</span>
            <button type="button" class="tb-media-pill" data-fb-audio="en" data-src="/videos/premium/feedbacks-reais-en.mp4" aria-pressed="${localeKey === "en" ? "true" : "false"}">EN</button>
            <button type="button" class="tb-media-pill" data-fb-audio="es" data-src="/videos/premium/feedbacks-reais-es.mp4" aria-pressed="${localeKey === "es" ? "true" : "false"}">ES</button>
            <button type="button" class="tb-media-pill" data-fb-audio="pt" data-src="/videos/premium/feedbacks-reais.mp4" aria-pressed="${localeKey === "pt-pt" ? "true" : "false"}">${t.mediaOrigAudio}</button>
          </div>
          <div class="tb-media-group">
            <span class="tb-media-label">${t.mediaCcLabel}:</span>
            <button type="button" class="tb-media-pill" data-fb-cc="en" aria-pressed="false">EN</button>
            <button type="button" class="tb-media-pill" data-fb-cc="es" aria-pressed="false">ES</button>
            <button type="button" class="tb-media-pill" data-fb-cc="off" aria-pressed="true">${t.mediaCcOff}</button>
          </div>
        </div>
      </div>
      <div class="tb-feedback-stack-label" aria-hidden="true">${t.reviewsAudioLabel}</div>
    </div>
    <div class="tb-feedback-prints-col">
      <button id="tbFeedbackStack" class="tb-feedback-stack" type="button" aria-label="${t.reviewsStackLabel}">
        <span class="tb-feedback-stack-card"><img src="/assets/feedbacks/feedback-1.png" alt="TB-BASS IR customer review 1" loading="lazy" width="610" height="1356"></span>
        <span class="tb-feedback-stack-card"><img src="/assets/feedbacks/feedback-2.png" alt="TB-BASS IR customer review 2" loading="lazy" width="610" height="1356"></span>
        <span class="tb-feedback-stack-card"><img src="/assets/feedbacks/feedback-3.png" alt="TB-BASS IR customer review 3" loading="lazy" width="610" height="1356"></span>
      </button>
      <div class="tb-feedback-stack-label" aria-hidden="true">${t.reviewsStackLabel}</div>
    </div>
  </div>
  <div class="tb-feedback-quotes">
    ${t.quotes.map((q) => `<blockquote class="tb-feedback-quote"><p>${q.text}</p><div class="tb-feedback-meta"><cite>${q.who}</cite><span class="tb-feedback-quote-tag">${q.tag}</span></div></blockquote>`).join("")}
  </div>
  <p class="tb-feedback-origin-note">${t.reviewsOrigin}</p>
  <dialog class="tb-feedback-dialog" id="tbFeedbackDialog" closedby="any" aria-label="${t.reviewsKicker}">
    <div class="tb-feedback-view" id="tbFeedbackView">
      <button type="button" class="tb-feedback-close" autofocus aria-label="Close">×</button>
      <button type="button" class="tb-feedback-nav" id="tbFeedbackPrev" aria-label="Previous">‹</button>
      <img id="tbFeedbackImage" src="/assets/feedbacks/feedback-1.png" alt="TB-BASS IR review">
      <button type="button" class="tb-feedback-nav" id="tbFeedbackNext" aria-label="Next">›</button>
      <span class="tb-feedback-counter" id="tbFeedbackCounter" aria-live="polite"></span>
    </div>
  </dialog>
  <script>
  (()=>{
    const sources=['/assets/feedbacks/feedback-1.png','/assets/feedbacks/feedback-2.png','/assets/feedbacks/feedback-3.png'];
    const stack=document.getElementById('tbFeedbackStack');
    const dialog=document.getElementById('tbFeedbackDialog');
    const image=document.getElementById('tbFeedbackImage');
    const counter=document.getElementById('tbFeedbackCounter');
    const prev=document.getElementById('tbFeedbackPrev');
    const next=document.getElementById('tbFeedbackNext');
    if(!stack||!dialog||!image||!counter||!prev||!next)return;
    let index=0;
    const render=()=>{image.src=sources[index];counter.textContent=\`\${index+1} / \${sources.length}\`;};
    const move=step=>{index=(index+step+sources.length)%sources.length;render();};
    stack.addEventListener('click',()=>{index=0;render();if(typeof dialog.showModal==='function')dialog.showModal();else dialog.setAttribute('open','');});
    prev.addEventListener('click',()=>move(-1));
    next.addEventListener('click',()=>move(1));
    dialog.querySelector('.tb-feedback-close').addEventListener('click',()=>dialog.close());
    dialog.addEventListener('keydown',e=>{if(e.key==='ArrowLeft')move(-1);if(e.key==='ArrowRight')move(1);});
  })();
  </script>
</section>

<section id="video-demo" class="tb-sales-video" aria-labelledby="tbSalesVideoTitle">
  <div class="tb-sales-video-copy">
    <span class="tb-sales-video-kicker">${t.demoKicker}</span>
    <h2 id="tbSalesVideoTitle">${t.demoTitle}</h2>
    <p class="tb-sales-video-subtitle">${t.demoSub}</p>
  </div>
  <div class="tb-sales-video-layout">
    <div class="tb-sales-video-stage">
      <div class="tb-sales-video-frame" id="tbSalesVideoFrame">
        <video id="tbSalesVideo" class="tb-sales-video-player" controls playsinline preload="metadata" crossorigin="anonymous" poster="/videos/premium/criativo-1-poster.jpg" src="${t.demoVideoSrc}">
          <track id="tbDemoTrackEn" kind="subtitles" srclang="en" label="English" src="/videos/premium/criativo-1-en.vtt">
          <track id="tbDemoTrackEs" kind="subtitles" srclang="es" label="Español" src="/videos/premium/criativo-1-es.vtt">
        </video>
        <button type="button" class="tb-sales-video-play" id="tbSalesVideoPlay">${t.demoPlay}</button>
      </div>
      <div class="tb-media-controls" role="group" aria-label="${t.mediaAudioLabel} / ${t.mediaCcLabel}">
        <div class="tb-media-group">
          <span class="tb-media-label">${t.mediaAudioLabel}:</span>
          <button type="button" class="tb-media-pill" data-demo-audio="en" data-src="/videos/premium/criativo-1-en.mp4" aria-pressed="${localeKey === "en" ? "true" : "false"}">EN</button>
          <button type="button" class="tb-media-pill" data-demo-audio="es" data-src="/videos/premium/criativo-1-es.mp4" aria-pressed="${localeKey === "es" ? "true" : "false"}">ES</button>
          <button type="button" class="tb-media-pill" data-demo-audio="pt" data-src="/videos/premium/criativo-1.mp4" aria-pressed="${localeKey === "pt-pt" ? "true" : "false"}">${t.mediaOrigAudio}</button>
        </div>
        <div class="tb-media-group">
          <span class="tb-media-label">${t.mediaCcLabel}:</span>
          <button type="button" class="tb-media-pill" data-demo-cc="en" aria-pressed="false">EN</button>
          <button type="button" class="tb-media-pill" data-demo-cc="es" aria-pressed="false">ES</button>
          <button type="button" class="tb-media-pill" data-demo-cc="off" aria-pressed="true">${t.mediaCcOff}</button>
        </div>
      </div>
    </div>
    <div class="tb-sales-video-panel">
      <h3>${t.demoPanelTitle}</h3>
      <p class="tb-sales-video-panel-desc">${t.demoPanelDesc}</p>
      <ul class="tb-video-ir-list">
        ${t.demoItems.map((d) => `<li><a class="tb-video-ir-link" href="#card-${d.id}"><div><strong>${d.title}</strong><span>${d.tag}</span></div><span class="tb-video-ir-go">${t.demoGo}</span></a></li>`).join("\n        ")}
      </ul>
      <div class="tb-demo-compare-strip">
        <p class="tb-demo-compare-label">${t.demoCompareLabel}</p>
        <div class="tb-demo-quick-grid">
          <button type="button" class="tb-demo-quick-btn" onclick="if(window.openCardVideoModal)window.openCardVideoModal('fender-ultra-2')"><span aria-hidden="true">▶</span> Fender Ultra 2</button>
          <button type="button" class="tb-demo-quick-btn" onclick="if(window.openCardVideoModal)window.openCardVideoModal('sadowsky-metroline')"><span aria-hidden="true">▶</span> Sadowsky Metroline</button>
          <button type="button" class="tb-demo-quick-btn" onclick="if(window.openCardVideoModal)window.openCardVideoModal('trb-jp2')"><span aria-hidden="true">▶</span> TRB JP2</button>
          <button type="button" class="tb-demo-quick-btn" onclick="if(window.openCardVideoModal)window.openCardVideoModal('sadowsky-m5')"><span aria-hidden="true">▶</span> Sadowsky M5</button>
        </div>
        <button type="button" class="tb-demo-all-btn" onclick="if(window.openCardVideoModal)window.openCardVideoModal('fender-ultra-2')"><span aria-hidden="true">▶</span> ${t.demoAllModalBtn}</button>
      </div>
      <div class="tb-video-panel-actions">
        <a class="tb-video-cta-primary" href="#produtos">${t.demoAllBtn}</a>
      </div>
    </div>
  </div>
</section>
<script>
(()=>{
  const players = [['tbFeedbackVideo','tbFeedbackVideoFrame','tbFeedbackVideoPlay'],['tbSalesVideo','tbSalesVideoFrame','tbSalesVideoPlay']]
    .map(([v,f,p])=>({video:document.getElementById(v),frame:document.getElementById(f),play:document.getElementById(p)}))
    .filter(item=>item.video&&item.frame&&item.play);
  players.forEach(item=>{
    const setPlaying = playing => { item.frame.classList.toggle('is-playing', playing); item.play.hidden = playing; };
    const markStarted = () => { item.frame.classList.add('has-started'); item.play.hidden = true; };
    item.play.addEventListener('click',()=>{ markStarted(); item.video.play(); });
    item.video.addEventListener('seeking', markStarted, { once: true });
    item.video.addEventListener('play',()=>{
      markStarted();
      players.forEach(other=>{if(other!==item&&!other.video.paused)other.video.pause();});
      const cardVideo = document.getElementById('tbCardVideoPlayer');
      if(cardVideo && !cardVideo.paused) cardVideo.pause();
      setPlaying(true);
    });
    item.video.addEventListener('pause',()=>setPlaying(false));
    item.video.addEventListener('ended',()=>setPlaying(false));
  });

  const applyTrackMode = (videoEl, lang) => {
    if (!videoEl || !videoEl.textTracks) return;
    for (let i = 0; i < videoEl.textTracks.length; i += 1) {
      const tr = videoEl.textTracks[i];
      tr.mode = lang !== 'off' && tr.language === lang ? 'showing' : 'hidden';
    }
  };

  const setPressed = (selector, attr, val) => {
    document.querySelectorAll(selector).forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.getAttribute(attr) === val));
    });
  };

  const pageLocale = "${localeKey}";
  const wireMediaSelectors = (videoEl, audioAttr, ccAttr) => {
    if (!videoEl) return;
    applyTrackMode(videoEl, 'off');
    document.querySelectorAll('[' + ccAttr + ']').forEach((btn) => {
      btn.addEventListener('click', () => {
        const lang = btn.getAttribute(ccAttr) || 'off';
        applyTrackMode(videoEl, lang);
        setPressed('[' + ccAttr + ']', ccAttr, lang);
      });
    });
    document.querySelectorAll('[' + audioAttr + ']').forEach((btn) => {
      btn.addEventListener('click', () => {
        const lang = btn.getAttribute(audioAttr);
        const nextSrc = btn.getAttribute('data-src');
        if (!nextSrc || videoEl.getAttribute('src') === nextSrc) return;
        const prevTime = Number.isFinite(videoEl.currentTime) ? videoEl.currentTime : 0;
        const wasPlaying = !videoEl.paused;
        videoEl.setAttribute('src', nextSrc);
        videoEl.load();
        videoEl.addEventListener('loadedmetadata', () => {
          if (prevTime > 0 && Number.isFinite(videoEl.duration)) {
            try { videoEl.currentTime = Math.min(prevTime, Math.max(0, videoEl.duration - 0.1)); } catch (_e) {}
          }
          if (wasPlaying) videoEl.play().catch(() => {});
        }, { once: true });
        setPressed('[' + audioAttr + ']', audioAttr, lang);
        const autoCc = lang === 'pt' && (pageLocale === 'en' || pageLocale === 'es') ? pageLocale : 'off';
        applyTrackMode(videoEl, autoCc);
        setPressed('[' + ccAttr + ']', ccAttr, autoCc);
      });
    });
  };

  wireMediaSelectors(document.getElementById('tbFeedbackVideo'), 'data-fb-audio', 'data-fb-cc');
  wireMediaSelectors(document.getElementById('tbSalesVideo'), 'data-demo-audio', 'data-demo-cc');
})();
</script>

<section id="toneNavigator" aria-labelledby="toneNavigatorTitle">
  <div class="tb-catalog-panel">
    <span class="tone-navigator-kicker">${t.navKicker}</span>
    <h2 id="toneNavigatorTitle">${t.navTitle}</h2>
    <div class="tb-catalog-controls">
      <div class="tb-search-wrap">
        <svg class="tb-search-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>
        </svg>
        <label for="catalogSearch" class="sr-only">${t.searchLabel}</label>
        <input id="catalogSearch" class="tb-search-input" type="search" placeholder="${t.searchPlaceholder}" autocomplete="off">
      </div>
      <div class="tone-filter-row">
        <button type="button" data-tone-filter="all" aria-pressed="true">${t.filterAll}</button>
        <button type="button" data-tone-filter="vintage" aria-pressed="false">${t.filterVintage}</button>
        <button type="button" data-tone-filter="modern" aria-pressed="false">${t.filterModern}</button>
        <button type="button" data-tone-filter="hifi" aria-pressed="false">${t.filterHiFi}</button>
        <button type="button" data-tone-filter="punch" aria-pressed="false">${t.filterPunch}</button>
      </div>
      <div id="catalogCount" class="tb-catalog-count" aria-live="polite"></div>
    </div>
  </div>
</section>

<section id="kit-vitrine" class="tb-kit-section" aria-labelledby="kitHeadline">
  <div class="kit-header">
    <span class="kit-tag">${t.kitTag}</span>
    <h2 id="kitHeadline">${t.kitHeadline}</h2>
    <p id="kitSubcopy">${t.kitSubcopy}</p>
  </div>
  <div id="tbKitTierGrid" class="kit-tier-grid">
    ${t.kitTiers.map((tier) => `<article class="kit-tier-card${tier.tier === 4 ? " is-hero" : ""}" data-tier="${tier.tier}"><div class="kit-tier-top"><span class="kit-tier-count">${tier.count}</span><span class="kit-tier-state">${tier.state}</span></div><div class="kit-tier-pct">${tier.pct}</div><h3>${tier.title}</h3><p>${tier.desc}</p></article>`).join("\n    ")}
  </div>
  <div class="kit-meter-panel">
    <div class="kit-meter-meta">
      <span id="tbKitMeterStatus" class="kit-meter-status">${t.kitMeterFallback}</span>
      <span id="tbKitMeterSaving" class="kit-meter-saving"></span>
    </div>
    <progress id="tbKitProgress" class="tb-kit-progress" max="4" value="0" aria-labelledby="tbKitMeterStatus"></progress>
    <div class="kit-cta-row">
      <a class="tb-kit-cta-primary" href="#produtos">${t.kitCta}</a>
      <button type="button" id="tbKitQuickFillBtn" class="tb-kit-cta-secondary">${t.kitQuickFill}</button>
    </div>
  </div>
  <p class="kit-payment-note">${t.kitPayNote}</p>
</section>

<div class="tb-intl-price-note">${t.priceBanner}</div>

<div id="produtos" class="grid"></div>
<div id="catalogEmptyState" class="tb-catalog-empty" hidden>
  <h3>${t.emptyTitle}</h3>
  <p>${t.emptyCopy}</p>
  <button type="button" id="catalogEmptyReset">${t.emptyBtn}</button>
</div>

<section id="faq">
  <h2>${t.faqTitle}</h2>
  ${t.faqs.map((f, idx) => f.items
    ? `<details${idx === 0 ? " open" : ""}><summary><b>${f.q}</b></summary><div class="tb-faq-compat-list">${f.items.map((it) => `<div class="tb-faq-compat-item">${it}</div>`).join("")}</div></details>`
    : `<details${idx === 0 ? " open" : ""}><summary><b>${f.q}</b></summary><p>${f.a}</p></details>`).join("\n  ")}
</section>

<section id="suporte-pos-compra" class="tb-support-section" aria-labelledby="tbSupportTitle">
  <span class="tb-support-kicker">${t.supportKicker}</span>
  <h2 id="tbSupportTitle">${t.supportTitle}</h2>
  <p class="tb-support-lead">${t.supportLead}</p>
  <div class="tb-support-grid">
    ${t.supportCards.map((sc) => `<div class="tb-support-card"><h3>${sc.title}</h3><p>${sc.body}</p></div>`).join("\n    ")}
  </div>
  <div class="tb-support-actions">
    <a class="tb-support-btn-wa" href="#tbFooterSupport">${t.supportWaAnchor}</a>
    <a class="tb-support-btn-policy" href="/politica-de-devolucao/">${t.supportPolicyBtn}</a>
  </div>
</section>

<footer>
  <div class="tb-footer-inner">
    <div class="tb-footer-grid">
      <div>
        <a class="tb-site-brand" href="#conversionHero" aria-label="TB-BASS IR"><em class="tb-brand-mark" aria-hidden="true" style="font-style:normal;"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><line x1="4" y1="10" x2="4" y2="14"/><line x1="9" y1="6" x2="9" y2="18"/><line x1="14" y1="3" x2="14" y2="21"/><line x1="19" y1="8" x2="19" y2="16"/></svg></em>TB-BASS <span>IR</span></a>
        <p class="tb-footer-brand-desc">${t.footerDesc}</p>
        <p class="tb-footer-promo-note">${t.footerPromoNote}</p>
      </div>
      <div>
        <div class="tb-footer-col-title">${t.footerNav}</div>
        <ul class="tb-footer-list">
          <li><a href="#produtos">${t.footerCatalog}</a></li>
          <li><a href="#kit-vitrine">${t.footerBundleLink}</a></li>
          <li><a href="#video-demo">${t.footerDemo}</a></li>
          <li><a href="#faq">${t.navFaq}</a></li>
        </ul>
      </div>
      <div>
        <div class="tb-footer-col-title">${t.footerSupportTitle}</div>
        <div id="tbFooterSupport" class="tb-footer-support">
          <span>${t.footerSupportLabel}</span>
          <a class="tb-whatsapp-direct" href="https://wa.me/message/3QND546Y75L3M1" target="_blank" rel="noopener">${t.footerWa}</a>
        </div>
        <ul class="tb-footer-list">
          <li><a href="https://www.instagram.com/silasmarinhobx/" target="_blank" rel="noopener">Instagram @silasmarinhobx</a></li>
          <li><a href="/politica-de-devolucao/">${t.footerRefund}</a></li>
          <li><a href="/politica-de-privacidade/">${t.footerPrivacy}</a></li>
          <li><a href="/termos-de-uso/">${t.footerTerms}</a></li>
        </ul>
      </div>
    </div>
    <div class="tb-footer-meta">
      <span>${t.footerRights}</span>
      <span>${t.footerProc}</span>
    </div>
    <div class="tb-footer-legal">${t.footerLegal}</div>
  </div>
</footer>

<div id="whats-menu-wrap">
  <a id="whats-float" class="tb-whatsapp-direct" href="https://wa.me/message/3QND546Y75L3M1" target="_blank" rel="noopener" aria-label="${t.waAria}">
    <svg viewBox="0 0 32 32" width="30" height="30" aria-hidden="true">
      <path d="M16.004 3.2c-7.06 0-12.8 5.74-12.8 12.8 0 2.256.592 4.46 1.716 6.404L3.1 29.05l6.816-1.788A12.74 12.74 0 0 0 16.004 28.8c7.06 0 12.8-5.74 12.8-12.8s-5.74-12.8-12.8-12.8zm7.448 18.08c-.312.88-1.816 1.68-2.512 1.784-.64.096-1.452.136-2.344-.148-.54-.172-1.236-.4-2.12-.78-3.728-1.608-6.16-5.36-6.348-5.612-.184-.252-1.516-2.016-1.516-3.844 0-1.828.956-2.728 1.296-3.1.34-.372.74-.464.988-.464.248 0 .496.004.712.012.228.012.536-.088.836.636.312.744 1.056 2.576 1.148 2.764.092.188.152.408.028.66-.12.252-.184.408-.368.628-.184.22-.392.492-.56.66-.184.184-.376.384-.16.756.216.372.96 1.584 2.064 2.568 1.42 1.264 2.616 1.656 2.988 1.84.372.188.588.156.804-.092.216-.252.928-1.084 1.176-1.456.248-.372.496-.312.836-.188.34.124 2.168 1.02 2.54 1.208.372.184.62.28.712.432.092.156.092.9-.22 1.78z"/>
    </svg>
  </a>
</div>

<dialog id="tbCartDialog" class="tb-cart-drawer" closedby="any" aria-labelledby="tbCartTitle">
  <div class="tb-cart-head">
    <h2 id="tbCartTitle">${t.cartTitle}</h2>
    <button type="button" id="tbCartCloseBtn" class="tb-cart-close-btn" autofocus aria-label="${t.cartClose}">${t.cartClose}</button>
  </div>
  <div class="tb-cart-hint-wrap">
    <div id="tbCartHint" class="tb-cart-hint"></div>
    <progress id="tbCartProgress" class="tb-kit-progress is-compact" max="4" value="0" aria-labelledby="tbCartHint"></progress>
  </div>
  <ul id="tbCartItems" class="tb-cart-items" role="list"></ul>
  <div class="tb-cart-foot">
    <div class="tb-cart-summary-row"><span>${t.cartSubtotal}</span><span id="tbCartSubtotal">$0.00 USD</span></div>
    <div class="tb-cart-summary-row is-discount"><span id="tbCartDiscountLabel"></span><span id="tbCartDiscount">-$0.00 USD</span></div>
    <div class="tb-cart-summary-row is-total"><span>${t.cartTotal}</span><span id="tbCartTotal">$0.00 USD</span></div>
    <p class="tb-cart-payment-note">${t.cartNote}</p>
    <p id="tbCartError" class="tb-cart-error" role="status" aria-live="polite"></p>
    <button type="button" id="tbCartCheckoutBtn" class="tb-cart-checkout-btn" disabled>${t.cartStickyGo}</button>
    <button type="button" id="tbCartClearBtn" class="tb-cart-clear-btn" hidden>${t.cartClear}</button>
  </div>
</dialog>

<aside id="tbCartStickyBar" class="tb-cart-sticky-bar" aria-label="${t.cartLabel}" hidden>
  <div class="tb-cart-sticky-inner">
    <div class="tb-cart-sticky-meta">
      <span id="tbCartStickySummary" class="tb-cart-sticky-summary"></span>
      <span id="tbCartStickyTotal" class="tb-cart-sticky-total">$0.00 USD</span>
    </div>
    <div class="tb-cart-sticky-actions">
      <button type="button" id="tbCartStickyViewBtn" class="tb-cart-sticky-view">${t.cartStickyView}</button>
      <button type="button" id="tbCartStickyCheckoutBtn" class="tb-cart-sticky-go">${t.cartStickyGo}</button>
    </div>
  </div>
</aside>

<script>window.TB_INTL_LOCALE = "${localeKey}";</script>
<script src="/js/cart-core-usd.js?v=20261221-usd-cart-v2"></script>
<script src="/js/store-intl.js?v=20261223-intl-ux-v2"></script>
<script>
const topBasses = ${topBassesJson};
let currentStageIndex = 0;
let stageInterval = null;
function switchStage(index) {
  currentStageIndex = index;
  const bass = topBasses[index];
  const imgEl = document.getElementById('heroStageImg');
  const nameEl = document.getElementById('heroStageName');
  const rankEl = document.getElementById('heroStageRank');
  const dots = document.querySelectorAll('.stage-dot');
  if (!imgEl || !nameEl || !rankEl) return;
  imgEl.style.opacity = '0';
  imgEl.style.transform = 'scale(0.96)';
  setTimeout(() => {
    imgEl.src = bass.img;
    imgEl.alt = bass.alt;
    nameEl.innerText = bass.name;
    rankEl.innerText = bass.rank;
    imgEl.style.opacity = '1';
    imgEl.style.transform = 'scale(1)';
  }, 180);
  dots.forEach((dot, idx) => dot.classList.toggle('active', idx === index));
}
function startStageAutoRotate() {
  if (stageInterval) clearInterval(stageInterval);
  stageInterval = setInterval(() => switchStage((currentStageIndex + 1) % topBasses.length), 12000);
}
startStageAutoRotate();
const stageCard = document.getElementById('heroStageCard');
if (stageCard) {
  stageCard.addEventListener('mouseenter', () => clearInterval(stageInterval));
  stageCard.addEventListener('mouseleave', () => startStageAutoRotate());
}
</script>
</body>
</html>
`;
}

for (const locale of ["en", "es", "pt-pt"]) {
  const outDir = path.join(ROOT, "public", locale);
  fs.mkdirSync(outDir, { recursive: true });
  const outFile = path.join(outDir, "index.html");
  fs.writeFileSync(outFile, renderPage(locale), "utf-8");
  console.log(`Wrote ${outFile}`);
}
