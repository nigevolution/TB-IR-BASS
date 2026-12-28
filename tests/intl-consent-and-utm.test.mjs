import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { createUsdCartCheckoutHandler } from "../netlify/functions/create-cart-checkout-usd.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
const CONSENT_JS = path.join(ROOT, "public", "js", "consent-intl.js");
const STORE_INTL_JS = path.join(ROOT, "public", "js", "store-intl.js");
const INTL_PAGES = [
  { key: "pt-pt", lang: "pt-PT", file: path.join(ROOT, "public", "pt-pt", "index.html"), privacyUrl: "/pt-pt/privacidade/" },
  { key: "es", lang: "es", file: path.join(ROOT, "public", "es", "index.html"), privacyUrl: "/es/privacidad/" },
  { key: "en", lang: "en", file: path.join(ROOT, "public", "en", "index.html"), privacyUrl: "/en/privacy/" }
];

function createStorage(seed = {}) {
  const map = new Map(Object.entries(seed));
  return {
    get length() { return map.size; },
    key(i) { return Array.from(map.keys())[i] ?? null; },
    getItem(k) { return map.has(k) ? map.get(k) : null; },
    setItem(k, v) { map.set(String(k), String(v)); },
    removeItem(k) { map.delete(k); },
    clear() { map.clear(); },
    _keys() { return Array.from(map.keys()); },
    _dump() { return Object.fromEntries(map.entries()); }
  };
}

function makeFakeElement(tag) {
  const attrs = new Map();
  const listeners = new Map();
  const el = {
    tagName: String(tag || "DIV").toUpperCase(),
    id: "",
    type: "",
    className: "",
    textContent: "",
    innerHTML: "",
    hidden: false,
    checked: false,
    disabled: false,
    src: "",
    async: false,
    href: "",
    children: [],
    style: {},
    setAttribute(k, v) {
      attrs.set(k, String(v));
      if (k === "id") el.id = String(v);
      if (k === "href") el.href = String(v);
      if (k === "src") el.src = String(v);
      if (k === "type") el.type = String(v);
    },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
    appendChild(child) { el.children.push(child); return child; },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatchEvent(ev) {
      for (const fn of listeners.get(ev.type) || []) fn.call(el, ev);
    },
    focus() { el._focused = true; },
    click() {
      if (typeof el.onclick === "function") el.onclick.call(el, { type: "click", target: el });
      el.dispatchEvent({ type: "click", target: el });
    },
    closest(sel) {
      if (sel === 'a[href*="pay.cakto.com.br"]' && el.tagName === "A" && String(el.href).includes("pay.cakto.com.br")) return el;
      return null;
    },
    querySelector() { return null; },
    parentNode: null
  };
  return el;
}

function runConsentHarness({
  lang = "pt-PT",
  search = "",
  hostname = "tbbassir.com.br",
  gpc = false,
  geoResponse = { country: "PT" },
  geoFail = false,
  geoDelayMs = 0,
  localSeed = {},
  sessionSeed = {},
  cookieSeed = ""
} = {}) {
  const src = fs.readFileSync(CONSENT_JS, "utf8");
  const localStorage = createStorage(localSeed);
  const sessionStorage = createStorage(sessionSeed);
  const headScripts = [];
  const docListeners = new Map();
  const byId = new Map();
  const footer = makeFakeElement("footer");
  const body = makeFakeElement("body");
  let reloadCount = 0;
  let cookieJar = String(cookieSeed || "");
  const deletedCookies = [];
  const timers = [];

  function registerIdsFromHtml(html) {
    const re = /\bid="([^"]+)"/g;
    let m;
    while ((m = re.exec(html)) !== null) {
      const id = m[1];
      if (!byId.has(id)) {
        const tag = id === "tbc-e" || id === "tbc-m" ? "input" : (id.startsWith("tbc-") ? "button" : "div");
        const node = makeFakeElement(tag);
        node.id = id;
        byId.set(id, node);
      }
    }
  }

  const bodyAppend = body.appendChild.bind(body);
  body.appendChild = (node) => {
    if (node.id) byId.set(node.id, node);
    if (node.innerHTML) registerIdsFromHtml(node.innerHTML);
    return bodyAppend(node);
  };
  const footerAppend = footer.appendChild.bind(footer);
  footer.appendChild = (node) => {
    if (node.id) byId.set(node.id, node);
    return footerAppend(node);
  };

  const head = makeFakeElement("head");
  const headAppend = head.appendChild.bind(head);
  head.appendChild = (node) => {
    if (node.tagName === "SCRIPT") headScripts.push(node);
    return headAppend(node);
  };

  const firstScript = makeFakeElement("script");
  firstScript.parentNode = {
    insertBefore(node) {
      if (node.tagName === "SCRIPT") headScripts.push(node);
      return node;
    }
  };

  const document = {
    readyState: "complete",
    documentElement: { lang },
    head,
    body,
    get cookie() { return cookieJar; },
    set cookie(val) {
      const str = String(val);
      if (/max-age=0|expires=Thu, 01 Jan 1970/i.test(str)) {
        deletedCookies.push(str);
        const name = str.split("=")[0].trim();
        cookieJar = cookieJar
          .split(";")
          .map((p) => p.trim())
          .filter((p) => p && !p.startsWith(name + "="))
          .join("; ");
      } else {
        cookieJar = cookieJar ? `${cookieJar}; ${str.split(";")[0]}` : str.split(";")[0];
      }
    },
    createElement(tag) {
      const el = makeFakeElement(tag);
      Object.defineProperty(el, "innerHTML", {
        get() { return this._html || ""; },
        set(v) { this._html = String(v); registerIdsFromHtml(this._html); }
      });
      return el;
    },
    getElementById(id) { return byId.get(id) || null; },
    querySelector(sel) { return sel === "footer" ? footer : null; },
    getElementsByTagName(tag) { return String(tag).toLowerCase() === "script" ? [firstScript] : []; },
    addEventListener(type, fn, opts) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push({ fn, opts });
    }
  };

  const location = {
    hostname,
    search,
    href: `https://${hostname}/${lang.toLowerCase()}/${search}`,
    reload() { reloadCount += 1; }
  };

  const navigator = { globalPrivacyControl: gpc };

  const fetchImpl = async () => {
    if (geoDelayMs > 0) await new Promise((r) => setTimeout(r, geoDelayMs));
    if (geoFail) throw new Error("geo unavailable");
    return { ok: true, json: async () => geoResponse };
  };

  const windowObj = {
    document,
    location,
    navigator,
    localStorage,
    sessionStorage,
    fetch: fetchImpl,
    URL,
    URLSearchParams,
    Date,
    Object,
    Array,
    String,
    Number,
    Boolean,
    JSON,
    RegExp,
    Error,
    setTimeout: (fn, ms) => {
      const id = setTimeout(fn, Math.min(ms, 20));
      timers.push(id);
      return id;
    },
    clearTimeout
  };
  windowObj.window = windowObj;
  windowObj.globalThis = windowObj;

  vm.runInNewContext(src, windowObj);

  const flush = () => new Promise((r) => setTimeout(r, 40));
  const dispatchDocClick = (anchor) => {
    for (const entry of docListeners.get("click") || []) {
      entry.fn({ type: "click", target: anchor });
    }
  };
  const dispatchKey = (key) => {
    for (const entry of docListeners.get("keydown") || []) {
      entry.fn({ type: "keydown", key, preventDefault() {} });
    }
  };
  const cleanup = () => timers.forEach((id) => clearTimeout(id));

  return {
    window: windowObj,
    document,
    localStorage,
    sessionStorage,
    headScripts,
    head,
    byId,
    footer,
    deletedCookies,
    get reloadCount() { return reloadCount; },
    get cookieJar() { return cookieJar; },
    flush,
    dispatchDocClick,
    dispatchKey,
    cleanup
  };
}

test("HTMLs internacionais removem rastreadores estáticos do head e carregam consent-intl.js", () => {
  for (const { key, file } of INTL_PAGES) {
    const html = fs.readFileSync(file, "utf8");
    const head = html.match(/<head>([\s\S]*?)<\/head>/i)?.[1] || "";
    assert.ok(head.includes('/js/consent-intl.js?v=20261226-intl-consent-v3'), `${key} deve carregar consent-intl.js v3`);
    assert.doesNotMatch(head, /googletagmanager\.com/i, `${key} não deve ter gtag estático`);
    assert.doesNotMatch(head, /connect\.facebook\.net|fbevents\.js/i, `${key} não deve ter fbevents estático`);
    assert.doesNotMatch(head, /cdn\.utmify\.com\.br/i, `${key} não deve ter UTMify estático`);
    assert.doesNotMatch(head, /G-FNRVG1V5MC|AW-18480330357|3042810826051489|6a1f37d4b460776ed0169286/, `${key} não deve inicializar IDs no head`);
    assert.doesNotMatch(html, /\[PREENCHER|class="falta"|data-netlify="true"/i, `${key} não deve ter placeholders nem Netlify Forms`);
  }
});

test("consent-intl.js define EUA_SEM_AVISO=false, CSS válido e botões Aceitar/Recusar/Personalizar iguais", () => {
  const src = fs.readFileSync(CONSENT_JS, "utf8");
  assert.match(src, /var\s+EUA_SEM_AVISO\s*=\s*false\b/);
  assert.doesNotMatch(src, /font:\s*700\s+15px\/1\s+inherit/);
  assert.match(src, /grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\)/);
  assert.doesNotMatch(src, /button\.s\s*\{[^}]*flex-basis:\s*100%/);
  assert.doesNotMatch(src, /button\.s\s*\{[^}]*background:\s*transparent/);
});

test("consent-intl.js não chama /api/geo de forma redundante quando EUA_SEM_AVISO=false", async () => {
  let fetchCalled = 0;
  const src = fs.readFileSync(CONSENT_JS, "utf8");
  const localStorage = createStorage();
  const sessionStorage = createStorage();
  const head = makeFakeElement("head");
  const body = makeFakeElement("body");
  const footer = makeFakeElement("footer");
  const byId = new Map();
  const register = (html) => {
    const re = /\bid="([^"]+)"/g; let m;
    while ((m = re.exec(html)) !== null) {
      if (!byId.has(m[1])) { const n = makeFakeElement("div"); n.id = m[1]; byId.set(m[1], n); }
    }
  };
  const bodyAppend = body.appendChild.bind(body);
  body.appendChild = (n) => { if (n.id) byId.set(n.id, n); if (n.innerHTML) register(n.innerHTML); return bodyAppend(n); };
  const footerAppend = footer.appendChild.bind(footer);
  footer.appendChild = (n) => { if (n.id) byId.set(n.id, n); return footerAppend(n); };
  const document = {
    readyState: "complete",
    documentElement: { lang: "pt-PT" },
    head, body, cookie: "",
    createElement(tag) {
      const el = makeFakeElement(tag);
      Object.defineProperty(el, "innerHTML", { get() { return this._h || ""; }, set(v) { this._h = String(v); register(this._h); } });
      return el;
    },
    getElementById: (id) => byId.get(id) || null,
    querySelector: (s) => s === "footer" ? footer : null,
    getElementsByTagName: () => [],
    addEventListener() {}
  };
  const win = {
    document, localStorage, sessionStorage,
    location: { hostname: "tbbassir.com.br", search: "", href: "https://tbbassir.com.br/pt-pt/", reload() {} },
    navigator: { globalPrivacyControl: false },
    fetch: async () => { fetchCalled += 1; return { ok: true, json: async () => ({ country: "PT" }) }; },
    URL, URLSearchParams, Date, Object, Array, String, Number, Boolean, JSON, RegExp, Error, setTimeout, clearTimeout
  };
  win.window = win; win.globalThis = win;
  vm.runInNewContext(src, win);
  assert.equal(byId.get("tbc").hidden, false, "banner deve abrir imediatamente sem esperar /api/geo");
  assert.equal(fetchCalled, 0, "não deve fazer fetch /api/geo quando EUA_SEM_AVISO=false");
});

test("consent-intl.js: recusa persiste em nova carga, upgrade só-estatística→aceitar recarrega e GPC limpa marketing mesmo com estatística=false", async () => {
  // 1) Recusa reexecutada em nova sessão
  const rejectedSeed = JSON.stringify({ v: 1, estatistica: false, marketing: false, data: Date.now() });
  const hRej = runConsentHarness({ lang: "es", localSeed: { tb_consent_v1: rejectedSeed }, search: "?utm_source=meta&fbclid=x" });
  await hRej.flush();
  try {
    assert.equal(hRej.byId.get("tbc").hidden, true);
    assert.equal(hRej.headScripts.length, 0);
    assert.equal(hRej.window.TBBassConsent.appendAllowedTracking("https://pay.cakto.com.br/xt9fy3s", "?utm_source=meta&utm_campaign=c1&fbclid=x&gclid=g1"), "https://pay.cakto.com.br/xt9fy3s?utm_source=meta&utm_campaign=c1");
    assert.deepEqual({ ...hRej.window.TBBassConsent.collectAllowedTracking("?utm_source=meta&utm_medium=paid&utm_campaign=c1&utm_term=t1&utm_content=ct1&fbclid=x&gclid=g1&gbraid=gb&wbraid=wb&sck=s1") }, {
      utm_source: "meta",
      utm_medium: "paid",
      utm_campaign: "c1",
      utm_term: "t1",
      utm_content: "ct1"
    });
  } finally { hRej.cleanup(); }

  // 2) Estatística somente -> abrir preferências -> aceitar Marketing => reload=1
  const hUp = runConsentHarness({ lang: "pt-PT" });
  await hUp.flush();
  try {
    hUp.byId.get("tbc-per").click();
    hUp.byId.get("tbc-e").checked = true;
    hUp.byId.get("tbc-m").checked = false;
    hUp.byId.get("tbc-per").click();
    assert.equal(hUp.reloadCount, 0);
    hUp.byId.get("tbc-abrir").click();
    hUp.byId.get("tbc-sim").click();
    assert.equal(hUp.reloadCount, 1, "ativar marketing após gtag já carregado deve recarregar para reinicializar Consent Mode");
  } finally { hUp.cleanup(); }

  // 3) {estatistica:false, marketing:true} salvo + GPC ligado depois -> limpa marketing e NÃO carrega gtag
  const mktOnly = JSON.stringify({ v: 1, estatistica: false, marketing: true, data: Date.now() });
  const hGpc = runConsentHarness({
    lang: "en", gpc: true,
    localSeed: { tb_consent_v1: mktOnly, lead: "l1", tbbass_cart_usd_v1: '["fender-ultra-2"]' },
    cookieSeed: "_fbp=1; tb_lang=en"
  });
  await hGpc.flush();
  try {
    assert.equal(hGpc.headScripts.length, 0, "GPC com estatistica=false não deve carregar nenhum script");
    assert.equal(hGpc.localStorage.getItem("lead"), null);
    assert.equal(hGpc.localStorage.getItem("tbbass_cart_usd_v1"), '["fender-ultra-2"]');
    assert.doesNotMatch(hGpc.cookieJar, /_fbp=/);
    assert.match(hGpc.cookieJar, /tb_lang=en/);
  } finally { hGpc.cleanup(); }
});

test("consent-intl.js remove UTMify completamente (mantendo apenas limpeza de chaves legadas no navegador)", () => {
  const src = fs.readFileSync(CONSENT_JS, "utf8");
  assert.doesNotMatch(src, /utmify\.com\.br|6a1f37d4b460776ed0169286|1147738740851849|window\.pixelId|UTMIFY_PIXEL|function\s+utmify|data-utmify-/i);
  assert.doesNotMatch(src, /e\s+Utmify|y\s+Utmify|and\s+Utmify|da\s+Utmify|de\s+Utmify/i, "textos do banner não podem mencionar Utmify");
  assert.match(src, /STORAGE_MARKETING_RE[\s\S]*utmify/i, "limpeza de storage pode remover restos legados de visitas antigas");
});

test("rodapés internacionais apontam privacidade, cookies, reembolso e termos para páginas internacionais próprias", () => {
  const specs = [
    { key: "pt-pt", priv: "/pt-pt/legal/#privacidade", cookies: "/pt-pt/legal/#cookies", refund: "/pt-pt/legal/#reembolso", terms: "/pt-pt/legal/#termos" },
    { key: "es", priv: "/es/legal/#privacidad", cookies: "/es/legal/#cookies", refund: "/es/legal/#reembolso", terms: "/es/legal/#terminos" },
    { key: "en", priv: "/en/legal/#privacy", cookies: "/en/legal/#cookies", refund: "/en/legal/#refund", terms: "/en/legal/#terms" }
  ];
  for (const sp of specs) {
    const html = fs.readFileSync(path.join(ROOT, "public", sp.key, "index.html"), "utf8");
    assert.ok(html.includes(`href="${sp.priv}"`), `${sp.key} deve linkar privacidade para ${sp.priv}`);
    assert.ok(html.includes(`href="${sp.cookies}"`), `${sp.key} deve linkar cookies para ${sp.cookies}`);
    assert.ok(html.includes(`href="${sp.refund}"`), `${sp.key} deve linkar reembolso para ${sp.refund}`);
    assert.ok(html.includes(`href="${sp.terms}"`), `${sp.key} deve linkar termos para ${sp.terms}`);
    assert.ok(!html.includes('href="/politica-de-privacidade/"'), `${sp.key} não deve mais linkar para /politica-de-privacidade/ BR`);
    assert.ok(!html.includes('href="/politica-de-devolucao/"'), `${sp.key} não deve mais linkar para /politica-de-devolucao/ BR`);
    assert.ok(!html.includes('href="/termos-de-uso/"'), `${sp.key} não deve mais linkar para /termos-de-uso/ BR`);
    assert.ok(fs.existsSync(path.join(ROOT, "public", sp.key, "legal", "index.html")), `${sp.key} página legal consolidada publicada`);
  }
});

test("páginas informativas de privacidade/cookies têm zero rastreamento, zero dados pessoais, zero placeholders, zero alegação de conformidade legal e cookies reais", () => {
  assert.equal(fs.existsSync(path.join(ROOT, "drafts")), false, "drafts/ não deve existir");
  for (const loc of ["pt-pt", "es", "en"]) {
    assert.equal(fs.existsSync(path.join(ROOT, "public", loc, "legal", "index.html")), true, `public/${loc}/legal deve existir`);
  }

  const forbiddenCommon = [
    /\b\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}\b/,
    /\b\d{2}\.\d{3}\.\d{3}\s+[A-ZÀ-Ý]{2,}/,
    /\b\d{3}\.\d{3}\.\d{3}-\d{2}\b/,
    /\[PREENCHER|\[CONFIRMAR|\[DEFINIR|\[DRAFT\]/i,
    /RASCUNHO|BORRADOR/i,
    /a confirmar|por confirmar|to be confirmed|\bpendente\b|\bpendiente\b|\bpending\b/i,
    /nota-interna|Nota interna|Internal tax review|Mandatory internal review/i,
    /raz[aã]o\s+social|raz[oó]n\s+social|legal\s+entity|legal\s+name/i,
    /conformidade\s+completa|em\s+conformidade\s+com|fully\s+compliant|cumple\s+plenamente|GDPR\s+compliant|RGPD\s+compliant/i,
    /nigevolution|45%|10%|fees_international_retrieve|internationalTaxAbsorbed|EUA_SEM_AVISO/i,
    /ajuda\/116|ajuda\/36|ajuda\/153|Minhas Vendas|PT 6%/i,
    /\$2\.00|\$25\.00/i,
    /utmify|6a1f37d4b460776ed0169286|1147738740851849/i,
    /data-netlify|netlify-honeypot|<form|<fieldset|<script/i,
    /googletagmanager|fbevents\.js|fbq\(|gtag\(|consent-intl/i,
    /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/
  ];

  const mustHaveCommon = [
    /TB-BASS IR/,
    /wa\.me\/message\/3QND546Y75L3M1/,
    /instagram\.com\/silasmarinhobx/,
    /href="\/(?:pt-pt\/reembolso|es\/reembolso|en\/refund)\/"/,
    /href="\/(?:pt-pt\/termos|es\/terminos|en\/terms)\/"/,
    /tbbass_cart_usd_v1/,
    /tb_consent_v1/,
    /tb_lang/,
    /\/api\/geo/,
    /_ga/,
    /_gcl_au/,
    /_gcl_aw/,
    /_gcl_dc/,
    /_gcl_ls/,
    /_fbp/,
    /_fbc/,
    /utm_source/,
    /fbclid/,
    /gclid/,
    /gbraid/,
    /wbraid/,
    /sck/,
    /tbbass_cart_v1/,
    /G-FNRVG1V5MC/,
    /AW-18480330357/,
    /3042810826051489/,
    /id="cookies"/
  ];

  for (const [loc, slug, canonical] of [
    ["pt-pt", "privacidade", "https://tbbassir.com.br/pt-pt/privacidade/"],
    ["es", "privacidad", "https://tbbassir.com.br/es/privacidad/"],
    ["en", "privacy", "https://tbbassir.com.br/en/privacy/"]
  ]) {
    const file = path.join(ROOT, "public", loc, slug, "index.html");
    assert.ok(fs.existsSync(file), `${file} deve existir`);
    const html = fs.readFileSync(file, "utf8");
    assert.ok(html.includes(`href="${canonical}"`), `${loc} deve definir canonical ${canonical}`);
    assert.ok(html.includes(`href="/${loc}/"`), `${loc} deve linkar de volta para /${loc}/`);
    assert.ok(!html.includes('href="/politica-de-devolucao/"'), `${loc}/${slug} não deve mais linkar para /politica-de-devolucao/ BR`);
    assert.ok(!html.includes('href="/termos-de-uso/"'), `${loc}/${slug} não deve mais linkar para /termos-de-uso/ BR`);
    assert.ok(html.includes("https://cakto.me/privacypolicy") && html.includes("Oracle Cloud"), "deve identificar a política da Cakto e a infraestrutura de dados");
    assert.match(html, /28 de dezembro de 2026|28 de diciembre de 2026|December 28, 2026/, `${loc}/${slug} deve atualizar data`);
    assert.match(html, /AM4Data, NAM e IR Misterioso de brinde ao fim de 14 dias|AM4Data, NAM e IR Misterioso de regalo a los 14 días|AM4Data, NAM and the bonus Mystery IR unlocked after 14 days/, `${loc}/${slug} deve documentar AM4Data, NAM e IR Misterioso em 14 dias`);
    assert.match(html, /utm_source[\s\S]*fbclid/, `${loc}/${slug} deve separar utm_* dos IDs de clique`);
    assert.doesNotMatch(html, /não são anexados aos links nem aos pedidos|no se añaden a los enlaces ni a las solicitudes|are not appended to checkout links or requests/i, `${loc}/${slug} não deve dizer que utm_* é bloqueado`);
    for (const rx of forbiddenCommon) {
      assert.doesNotMatch(html, rx, `${loc}/${slug} contém conteúdo proibido: ${rx}`);
    }
    for (const rx of mustHaveCommon) {
      assert.match(html, rx, `${loc}/${slug} deve documentar: ${rx}`);
    }
  }
});

test("HTMLs estáticos pt-pt e es mencionam taxa de serviço no fallback sem extrapolar PT/ES nem citar Cakto", () => {
  for (const key of ["pt-pt", "es"]) {
    const html = fs.readFileSync(path.join(ROOT, "public", key, "index.html"), "utf8");
    const note = html.match(/<div class="tb-intl-price-note">([\s\S]*?)<\/div>/)?.[1] || "";
    assert.match(note, /0[.,]99 USD/i, `${key} fallback deve mencionar taxa de serviço (~$0.99 USD)`);
    assert.doesNotMatch(note, /18[.,]80|18[.,]45|1[.,]04|Cakto/i, `${key} fallback não deve extrapolar PT/ES nem citar Cakto`);
  }
  const ptNote = fs.readFileSync(path.join(ROOT, "public", "pt-pt", "index.html"), "utf8").match(/<div class="tb-intl-price-note">([\s\S]*?)<\/div>/)?.[1] || "";
  assert.doesNotMatch(ptNote, /\bPortugal\b/, "fallback pt-pt deve valer para todos os países lusófonos roteados para /pt-pt/");
});

test("consent-intl.js: opt-in em todos os países (PT, ES, FR, US, GB, BR, AO e falha geo) sem disparar rastreadores antes do aceite", async () => {
  for (const cfg of [
    { lang: "pt-PT", geoResponse: { country: "PT" } },
    { lang: "es", geoResponse: { country: "ES" } },
    { lang: "en", geoResponse: { country: "FR" } },
    { lang: "en", geoResponse: { country: "US" } },
    { lang: "en", geoResponse: { country: "GB" } },
    { lang: "pt-PT", geoResponse: { country: "AO" } },
    { lang: "pt-PT", geoFail: true },
    { lang: "es", geoResponse: { country: null } }
  ]) {
    const h = runConsentHarness(cfg);
    await h.flush();
    try {
      assert.equal(h.byId.get("tbc").hidden, false, `banner deve aparecer para ${JSON.stringify(cfg)}`);
      assert.equal(h.headScripts.length, 0, `nenhum tracker deve carregar antes do aceite para ${JSON.stringify(cfg)}`);
      assert.equal(h.window.TBBassConsent.canTrackAnalytics(), false);
      assert.equal(h.window.TBBassConsent.canTrackMarketing(), false);
    } finally {
      h.cleanup();
    }
  }
});

test("consent-intl.js: textos e links legais por idioma (PT-PT, ES, EN) e Escape não aceita", async () => {
  for (const { lang, privacyUrl } of INTL_PAGES) {
    const h = runConsentHarness({ lang, geoResponse: { country: "PT" } });
    await h.flush();
    try {
      assert.ok(h.byId.get("tbc").innerHTML.includes(privacyUrl), `${lang} deve apontar para ${privacyUrl}`);
      h.dispatchKey("Escape");
      assert.equal(h.localStorage.getItem("tb_consent_v1"), null, "Escape não pode gravar aceite");
      assert.equal(h.headScripts.length, 0, "Escape não pode carregar rastreadores");
    } finally {
      h.cleanup();
    }
  }
});

test("consent-intl.js: Recusar grava escolha e não carrega rastreadores mesmo após recarregar", async () => {
  const h = runConsentHarness({ lang: "es", geoResponse: { country: "ES" }, search: "?utm_source=meta&fbclid=fb123" });
  await h.flush();
  try {
    h.byId.get("tbc-nao").click();
    assert.equal(h.byId.get("tbc").hidden, true);
    assert.equal(h.headScripts.length, 0);
    const saved = JSON.parse(h.localStorage.getItem("tb_consent_v1"));
    assert.equal(saved.estatistica, false);
    assert.equal(saved.marketing, false);

    const anchor = makeFakeElement("a");
    anchor.setAttribute("href", "https://pay.cakto.com.br/xt9fy3s");
    h.dispatchDocClick(anchor);
    const rejectedUrl = new URL(anchor.href);
    assert.equal(rejectedUrl.searchParams.get("utm_source"), "meta", "utm_* da URL deve ir ao checkout mesmo na recusa");
    assert.equal(rejectedUrl.searchParams.get("fbclid"), null, "fbclid não deve ser anexado quando marketing foi recusado");
    assert.equal(rejectedUrl.searchParams.get("gclid"), null, "gclid não deve ser anexado quando marketing foi recusado");
  } finally {
    h.cleanup();
  }
});

test("consent-intl.js: categorias separadas — somente Estatística carrega GA4 com Consent Mode v2 denied para ads, sem Meta/UTMify", async () => {
  const h = runConsentHarness({ lang: "en", geoResponse: { country: "US" }, search: "?utm_source=google&gclid=gc1" });
  await h.flush();
  try {
    h.byId.get("tbc-per").click();
    assert.equal(h.byId.get("tbc-op").hidden, false);
    h.byId.get("tbc-e").checked = true;
    h.byId.get("tbc-m").checked = false;
    h.byId.get("tbc-per").click();

    assert.equal(h.window.TBBassConsent.canTrackAnalytics(), true);
    assert.equal(h.window.TBBassConsent.canTrackMarketing(), false);
    const srcs = h.headScripts.map((s) => s.src);
    assert.ok(srcs.some((s) => s.includes("googletagmanager.com/gtag/js?id=G-FNRVG1V5MC")));
    assert.ok(!srcs.some((s) => s.includes("fbevents.js") || s.includes("utmify")));
    const consentCall = h.window.dataLayer.find((args) => args[0] === "consent" && args[1] === "default");
    assert.equal(consentCall[2].analytics_storage, "granted");
    assert.equal(consentCall[2].ad_storage, "denied");
    assert.equal(consentCall[2].ad_user_data, "denied");
    assert.equal(consentCall[2].ad_personalization, "denied");
  } finally {
    h.cleanup();
  }
});

test("consent-intl.js: Aceitar tudo carrega GA4/Ads/Meta (sem UTMify/pixelId) e permite UTMs no checkout", async () => {
  const h = runConsentHarness({
    lang: "pt-PT",
    geoResponse: { country: "PT" },
    search: "?utm_source=meta&utm_campaign=pt_launch&fbclid=fb99&gclid=gg1&ignored=x"
  });
  await h.flush();
  try {
    h.byId.get("tbc-sim").click();
    const srcs = h.headScripts.map((s) => s.src);
    assert.ok(srcs.some((s) => s.includes("googletagmanager.com/gtag/js?id=G-FNRVG1V5MC")));
    assert.ok(srcs.some((s) => s.includes("connect.facebook.net/en_US/fbevents.js")));
    assert.ok(!srcs.some((s) => s.includes("utmify")), "não deve carregar UTMify");
    assert.equal(h.window.pixelId, undefined, "não deve definir window.pixelId");
    const fbInitCalls = (h.window.fbq?.queue || []).filter((args) => args[0] === "init" && args[1] === "3042810826051489");
    assert.equal(fbInitCalls.length, 1, "fbq('init', '3042810826051489') deve ocorrer exatamente 1 vez");

    const anchor = makeFakeElement("a");
    anchor.setAttribute("href", "https://pay.cakto.com.br/xt9fy3s");
    h.dispatchDocClick(anchor);
    const u = new URL(anchor.href);
    assert.equal(u.searchParams.get("utm_source"), "meta");
    assert.equal(u.searchParams.get("utm_campaign"), "pt_launch");
    assert.equal(u.searchParams.get("fbclid"), "fb99");
    assert.equal(u.searchParams.get("gclid"), "gg1");
    assert.equal(u.searchParams.get("ignored"), null);
  } finally {
    h.cleanup();
  }
});

test("consent-intl.js: GPC é respeitado MESMO com preferências salvas {estatistica:true, marketing:true} e no clique em Aceitar", async () => {
  const saved = JSON.stringify({ v: 1, estatistica: true, marketing: true, data: Date.now() });
  const h = runConsentHarness({
    lang: "en",
    gpc: true,
    geoResponse: { country: "US" },
    search: "?utm_source=meta&fbclid=blocked",
    localSeed: {
      tb_consent_v1: saved,
      tbbass_cart_usd_v1: '["fender-ultra-2"]',
      lead: "utmify-lead",
      "lead-google": "lg",
      "utmify_fired_at:pv": "1",
      _gcl_ls: "1"
    },
    cookieSeed: "_fbp=fb.1; _ga=GA1; _gcl_au=1; tb_lang=en"
  });
  await h.flush();
  try {
    assert.equal(h.window.TBBassConsent.canTrackAnalytics(), true);
    assert.equal(h.window.TBBassConsent.canTrackMarketing(), false);
    const srcs = h.headScripts.map((s) => s.src);
    assert.ok(srcs.some((s) => s.includes("googletagmanager.com/gtag/js?id=G-FNRVG1V5MC")));
    assert.ok(!srcs.some((s) => s.includes("fbevents.js") || s.includes("utmify")), "GPC deve impedir Meta/UTMify");
    assert.equal(h.localStorage.getItem("tbbass_cart_usd_v1"), '["fender-ultra-2"]', "GPC não pode apagar carrinho");
    assert.equal(h.localStorage.getItem("lead"), null, "GPC deve limpar dados de marketing da UTMify");
    assert.equal(h.localStorage.getItem("lead-google"), null);
    assert.equal(h.localStorage.getItem("utmify_fired_at:pv"), null);
    assert.equal(h.localStorage.getItem("_gcl_ls"), null);
    assert.match(h.cookieJar, /tb_lang=en/);
    assert.doesNotMatch(h.cookieJar, /_fbp=|_gcl_au=/);

    const decorated = h.window.TBBassConsent.appendAllowedTracking("https://pay.cakto.com.br/xt9fy3s", "?utm_source=meta&utm_campaign=gpc_c&fbclid=blocked&gclid=blocked2&sck=s1");
    const decoratedUrl = new URL(decorated);
    assert.equal(decoratedUrl.searchParams.get("utm_source"), "meta", "utm_* em memória segue ao checkout mesmo com GPC");
    assert.equal(decoratedUrl.searchParams.get("utm_campaign"), "gpc_c");
    assert.equal(decoratedUrl.searchParams.get("fbclid"), null, "GPC deve bloquear fbclid");
    assert.equal(decoratedUrl.searchParams.get("gclid"), null, "GPC deve bloquear gclid");
    assert.equal(decoratedUrl.searchParams.get("sck"), null, "GPC deve bloquear sck");

    // Mesmo se abrir preferências e clicar em Aceitar com GPC ligado, marketing segue false
    h.byId.get("tbc-abrir").click();
    assert.equal(h.byId.get("tbc-m").disabled, true);
    h.byId.get("tbc-sim").click();
    assert.equal(h.window.TBBassConsent.canTrackMarketing(), false);
  } finally {
    h.cleanup();
  }
});

test("consent-intl.js: recusa na 1ª visita limpa rastros legados pré-existentes sem apagar carrinho ou idioma", async () => {
  const h = runConsentHarness({
    lang: "pt-PT",
    localSeed: {
      tbbass_cart_usd_v1: '["fender-ultra-2"]',
      lead: "legacy-lead",
      utmify_page_test: "1",
      _gcl_ls: "1"
    },
    cookieSeed: "_fbp=old; _ga=oldga; _gcl_au=oldgcl; tb_lang=pt-pt"
  });
  await h.flush();
  try {
    h.byId.get("tbc-nao").click();
    assert.equal(h.headScripts.length, 0);
    assert.equal(h.localStorage.getItem("lead"), null);
    assert.equal(h.localStorage.getItem("utmify_page_test"), null);
    assert.equal(h.localStorage.getItem("_gcl_ls"), null);
    assert.doesNotMatch(h.cookieJar, /_fbp=|_ga=|_gcl_au=/);
    assert.equal(h.localStorage.getItem("tbbass_cart_usd_v1"), '["fender-ultra-2"]');
    assert.match(h.cookieJar, /tb_lang=pt-pt/);
  } finally {
    h.cleanup();
  }
});

test("consent-intl.js: revogação limpa cookies/storage de rastreamento, preserva carrinho e idioma e recarrega", async () => {
  const saved = JSON.stringify({ v: 1, estatistica: true, marketing: true, data: Date.now() });
  const h = runConsentHarness({
    lang: "pt-PT",
    localSeed: {
      tb_consent_v1: saved,
      tbbass_cart_usd_v1: '["sadowsky-metroline"]',
      lead: "x",
      lastExternalReferrer: "https://facebook.com",
      utmify_page_test: "1"
    },
    sessionSeed: {
      tb_utm_source: "meta",
      tb_fbclid: "fb1"
    },
    cookieSeed: "_fbp=1; _ga=2; _ga_ABC=3; _gcl_au=4; _gid=5; tb_lang=pt-pt"
  });
  await h.flush();
  try {
    h.byId.get("tbc-abrir").click();
    h.byId.get("tbc-nao").click();
    assert.equal(h.reloadCount, 1);
    assert.equal(h.localStorage.getItem("tbbass_cart_usd_v1"), '["sadowsky-metroline"]');
    assert.equal(h.localStorage.getItem("lead"), null);
    assert.equal(h.localStorage.getItem("lastExternalReferrer"), null);
    assert.equal(h.localStorage.getItem("utmify_page_test"), null);
    assert.equal(h.sessionStorage.getItem("tb_utm_source"), null);
    assert.equal(h.sessionStorage.getItem("tb_fbclid"), null);
    assert.match(h.cookieJar, /tb_lang=pt-pt/);
    assert.doesNotMatch(h.cookieJar, /_fbp=|_ga=|_ga_ABC=|_gcl_au=|_gid=/);
  } finally {
    h.cleanup();
  }
});

test("consent-intl.js: expiração (181 dias), JSON corrompido e data futura voltam ao banner sem rastrear", async () => {
  for (const seed of [
    JSON.stringify({ v: 1, estatistica: true, marketing: true, data: Date.now() - 181 * 864e5 }),
    "{not-json",
    JSON.stringify({ v: 1, estatistica: "true", marketing: true, data: Date.now() }),
    JSON.stringify({ v: 1, estatistica: true, marketing: true, data: Date.now() + 3600_000 })
  ]) {
    const h = runConsentHarness({
      lang: "pt-PT",
      geoResponse: { country: "PT" },
      localSeed: { tb_consent_v1: seed }
    });
    await h.flush();
    try {
      assert.equal(h.byId.get("tbc").hidden, false);
      assert.equal(h.headScripts.length, 0);
    } finally {
      h.cleanup();
    }
  }
});

test("consent-intl.js: troca de idioma mantém escolha salva e exibe texto no idioma da nova página", async () => {
  const saved = JSON.stringify({ v: 1, estatistica: false, marketing: false, data: Date.now() });
  const hPt = runConsentHarness({ lang: "pt-PT", localSeed: { tb_consent_v1: saved } });
  const hEs = runConsentHarness({ lang: "es", localSeed: { tb_consent_v1: saved } });
  const hEn = runConsentHarness({ lang: "en", localSeed: { tb_consent_v1: saved } });
  await Promise.all([hPt.flush(), hEs.flush(), hEn.flush()]);
  try {
    assert.equal(hPt.byId.get("tbc").hidden, true);
    assert.equal(hEs.byId.get("tbc").hidden, true);
    assert.equal(hEn.byId.get("tbc").hidden, true);
    assert.equal(hPt.byId.get("tbc-abrir").textContent, "Preferências de cookies");
    assert.equal(hEs.byId.get("tbc-abrir").textContent, "Preferencias de cookies");
    assert.equal(hEn.byId.get("tbc-abrir").textContent, "Your privacy choices");
  } finally {
    hPt.cleanup(); hEs.cleanup(); hEn.cleanup();
  }
});

test("create-cart-checkout-usd: repassa UTMs permitidas no single e pack quando autorizadas e mantém URL limpa sem tracking", async () => {
  // Single com UTMs permitidas
  const singleTracked = await createUsdCartCheckoutHandler(new Request("https://tbbassir.com.br/.netlify/functions/create-cart-checkout-usd", {
    method: "POST",
    body: JSON.stringify({
      irIds: ["fender-ultra-2"],
      tracking: { utm_source: "meta", utm_medium: "paid", utm_campaign: "pt_launch", fbclid: "fb1", sck: "s1", unknown_bad: "x" }
    })
  }));
  const stBody = await singleTracked.json();
  const stUrl = new URL(stBody.checkoutUrl);
  assert.equal(stUrl.searchParams.get("utm_source"), "meta");
  assert.equal(stUrl.searchParams.get("utm_campaign"), "pt_launch");
  assert.equal(stUrl.searchParams.get("fbclid"), "fb1");
  assert.equal(stUrl.searchParams.get("sck"), "s1");
  assert.equal(stUrl.searchParams.get("unknown_bad"), null);

  // Single sem tracking (consentimento recusado / GPC)
  const singleClean = await createUsdCartCheckoutHandler(new Request("https://tbbassir.com.br/.netlify/functions/create-cart-checkout-usd", {
    method: "POST",
    body: JSON.stringify({ irIds: ["fender-ultra-2"], tracking: {} })
  }));
  assert.equal((await singleClean.json()).checkoutUrl, "https://pay.cakto.com.br/xt9fy3s");

  // Pack cache hit com UTMs vs sem UTMs
  const deps = {
    getSql: () => ({}),
    ensureSchema: async () => {},
    findCached: async () => ({ checkout_url: "https://pay.cakto.com.br/pack-cached?utm_source=existing" }),
    saveCached: async () => ({}),
    createOffer: async () => { throw new Error("should not create"); },
    syncWebhook: async () => {},
    checkRateLimit: async () => ({ allowed: true }),
    getAccessToken: async () => "tok",
    webhookId: ""
  };
  const packTracked = await createUsdCartCheckoutHandler(new Request("https://tbbassir.com.br/.netlify/functions/create-cart-checkout-usd", {
    method: "POST",
    body: JSON.stringify({
      irIds: ["fender-ultra-2", "sadowsky-metroline"],
      tracking: { utm_source: "overwrite-attempt", utm_campaign: "bundle_pt", gclid: "gc1" }
    })
  }), deps);
  const ptUrl = new URL((await packTracked.json()).checkoutUrl);
  assert.equal(ptUrl.searchParams.get("utm_source"), "existing");
  assert.equal(ptUrl.searchParams.get("utm_campaign"), "bundle_pt");
  assert.equal(ptUrl.searchParams.get("gclid"), "gc1");

  const packClean = await createUsdCartCheckoutHandler(new Request("https://tbbassir.com.br/.netlify/functions/create-cart-checkout-usd", {
    method: "POST",
    body: JSON.stringify({ irIds: ["fender-ultra-2", "sadowsky-metroline"], tracking: {} })
  }), { ...deps, findCached: async () => ({ checkout_url: "https://pay.cakto.com.br/pack-clean" }) });
  assert.equal((await packClean.json()).checkoutUrl, "https://pay.cakto.com.br/pack-clean");
});

test("store-intl.js: compra avulsa e pack respeitam consentimento para UTMs e links diretos", async () => {
  const storeSrc = fs.readFileSync(STORE_INTL_JS, "utf8");
  assert.match(storeSrc, /TBBassConsent/);
  assert.match(storeSrc, /canTrackMarketing/);
  assert.match(storeSrc, /appendAllowedTracking/);
  assert.doesNotMatch(storeSrc, /window\.open\(quote\.directCheckoutUrl,\s*"_blank"/, "compra avulsa não pode abrir quote.directCheckoutUrl sem decorador consentido");
});

function runStoreIntlCheckoutHarness(opts = {}) {
  const { locale = "pt-pt", search = "", country = "PT", cartSeed = [], consent = null } = opts;
  const cartCoreUsd = requireCartCore();
  const fx = requireFx();
  const byId = new Map();
  const openedUrls = [];
  const fetchCalls = [];
  const docListeners = new Map();
  const makeNode = (id = "") => ({
    id,
    textContent: "",
    innerHTML: "",
    hidden: false,
    disabled: false,
    value: "",
    href: "",
    open: false,
    dataset: {},
    style: {},
    children: [],
    classList: { toggle() {}, add() {}, remove() {} },
    setAttribute(k, v) { this[k] = v; },
    getAttribute(k) { return this[k] ?? null; },
    appendChild(c) { this.children.push(c); return c; },
    addEventListener(type, fn) {
      if (!this._l) this._l = new Map();
      if (!this._l.has(type)) this._l.set(type, []);
      this._l.get(type).push(fn);
    },
    click() {
      for (const fn of (this._l?.get("click") || [])) fn({ type: "click", target: this, currentTarget: this });
    },
    querySelector(sel) {
      if (!this._qs) this._qs = new Map();
      if (!this._qs.has(sel)) {
        const n = makeNode(sel);
        this._qs.set(sel, n);
      }
      return this._qs.get(sel);
    },
    load() {},
    play: async () => {},
    pause() {},
    showModal() { this.open = true; },
    close() { this.open = false; }
  });
  for (const id of [
    "produtos", "catalogCount", "catalogEmptyState", "tbCartHeaderBtn", "tbCartCount",
    "tbKitMeterStatus", "tbKitMeterSaving", "tbKitProgress", "tbCartItems", "tbCartHint",
    "tbCartProgress", "tbCartSubtotal", "tbCartDiscountLabel", "tbCartDiscount",
    "tbCartBonusRow", "tbCartBonusLabel", "tbCartBonusValue", "tbCartTotal",
    "tbCartCheckoutBtn", "tbCartClearBtn", "tbCartError", "tbCartStickyBar",
    "tbCartStickySummary", "tbCartStickyTotal", "tbCartDialog"
  ]) byId.set(id, makeNode(id));

  const noteEl = makeNode(".tb-intl-price-note");
  noteEl.innerHTML = "INITIAL_NOTE";
  let savedCart = [...cartSeed];
  const coreMock = {
    ...cartCoreUsd,
    loadCart: () => [...savedCart],
    saveCart: (ids) => { savedCart = [...ids]; return [...savedCart]; }
  };

  const win = {
    TB_INTL_LOCALE: locale,
    TBBassCartCoreUSD: coreMock,
    TBBassCurrencyEstimateUSD: {
      ...fx,
      fetchCountryCode: async () => country
    },
    TBBassConsent: consent,
    location: { search, href: `https://tbbassir.com.br/${locale}/${search}` },
    open(url) { openedUrls.push(url); },
    gtag() {},
    fetch: async (url, init) => {
      fetchCalls.push({ url, body: init?.body ? JSON.parse(init.body) : null });
      return {
        ok: true,
        status: 200,
        json: async () => ({ checkoutUrl: "https://pay.cakto.com.br/mock-pack" })
      };
    }
  };
  const bodyNode = makeNode("body");
  const origBodyAppend = bodyNode.appendChild.bind(bodyNode);
  bodyNode.appendChild = (c) => {
    if (c && c.id) byId.set(c.id, c);
    return origBodyAppend(c);
  };
  const doc = {
    documentElement: { classList: { toggle() {} } },
    body: bodyNode,
    getElementById: (id) => byId.get(id) || null,
    querySelector: (sel) => sel === ".tb-intl-price-note" ? noteEl : null,
    querySelectorAll: (sel) => (sel === "[data-buy-ir]" ? (opts.cardBuyNodes || []) : []),
    createElement: (tag) => makeNode(tag),
    addEventListener: (type, fn) => {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    }
  };
  const src = fs.readFileSync(STORE_INTL_JS, "utf8");
  vm.runInNewContext(src, {
    window: win,
    document: doc,
    location: win.location,
    fetch: win.fetch,
    URL,
    URLSearchParams,
    console,
    Math, Number, String, Array, Set, Object, Map, Promise, JSON, encodeURIComponent
  });
  return { win, doc, docListeners, byId, noteEl, openedUrls, fetchCalls };
}

import { createRequire } from "node:module";
const reqMod = createRequire(import.meta.url);
const requireCartCore = () => reqMod("../public/js/cart-core-usd.js");
const requireFx = () => reqMod("../public/js/currency-estimate-usd.js");

function makeConsentMock(marketingAllowed) {
  const utmOnly = ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content"];
  const mktOnly = ["fbclid", "gclid", "gbraid", "wbraid", "sck"];
  const allowedKeys = () => (marketingAllowed ? utmOnly.concat(mktOnly) : utmOnly);
  return {
    canTrackMarketing: () => marketingAllowed,
    collectAllowedTracking: (search) => {
      const p = new URLSearchParams(search);
      const out = {};
      for (const k of allowedKeys()) {
        if (p.get(k)) out[k] = p.get(k);
      }
      return out;
    },
    appendAllowedTracking: (rawUrl, search) => {
      const u = new URL(rawUrl);
      const p = new URLSearchParams(search);
      for (const k of allowedKeys()) {
        if (p.get(k) && !u.searchParams.has(k)) u.searchParams.set(k, p.get(k));
      }
      return u.href;
    }
  };
}

test("store-intl.js runtime: compra avulsa e pack respeitam consentimento para UTMs e exibem aviso de taxa dos EUA", async () => {
  // Single IR COM consentimento marketing
  const sOk = runStoreIntlCheckoutHarness({
    locale: "pt-pt",
    search: "?utm_source=meta&utm_campaign=pt_test&fbclid=fb123",
    country: "PT",
    cartSeed: ["fender-ultra-2"],
    consent: makeConsentMock(true)
  });
  sOk.byId.get("tbCartCheckoutBtn").click();
  assert.equal(sOk.openedUrls.length, 1);
  const singleUrlOk = new URL(sOk.openedUrls[0]);
  assert.equal(singleUrlOk.searchParams.get("utm_source"), "meta");
  assert.equal(singleUrlOk.searchParams.get("utm_campaign"), "pt_test");
  assert.equal(singleUrlOk.searchParams.get("fbclid"), "fb123");

  // Single IR SEM consentimento marketing (recusado ou GPC) -> envia utm_* e bloqueia fbclid/gclid
  const sNo = runStoreIntlCheckoutHarness({
    locale: "pt-pt",
    search: "?utm_source=meta&utm_campaign=pt_test&fbclid=fb123&gclid=gc123",
    country: "PT",
    cartSeed: ["fender-ultra-2"],
    consent: makeConsentMock(false)
  });
  sNo.byId.get("tbCartCheckoutBtn").click();
  const singleUrlNo = new URL(sNo.openedUrls[0]);
  assert.equal(singleUrlNo.searchParams.get("utm_source"), "meta");
  assert.equal(singleUrlNo.searchParams.get("utm_campaign"), "pt_test");
  assert.equal(singleUrlNo.searchParams.get("fbclid"), null);
  assert.equal(singleUrlNo.searchParams.get("gclid"), null);

  // Pack (2 IRs) COM consentimento marketing
  const pOk = runStoreIntlCheckoutHarness({
    locale: "es",
    search: "?utm_source=google&gclid=gc777",
    country: "ES",
    cartSeed: ["fender-ultra-2", "sadowsky-metroline"],
    consent: makeConsentMock(true)
  });
  pOk.byId.get("tbCartCheckoutBtn").click();
  await new Promise((r) => setImmediate(r));
  assert.equal(pOk.fetchCalls.length, 1);
  assert.deepEqual(pOk.fetchCalls[0].body.tracking, { utm_source: "google", gclid: "gc777" });

  // Pack (2 IRs) SEM consentimento marketing -> envia apenas utm_*, bloqueia gclid/fbclid
  const pNo = runStoreIntlCheckoutHarness({
    locale: "en",
    search: "?utm_source=google&utm_medium=cpc&gclid=gc777&fbclid=fb777",
    country: "US",
    cartSeed: ["fender-ultra-2", "sadowsky-metroline"],
    consent: makeConsentMock(false)
  });
  await new Promise((r) => setImmediate(r));
  assert.match(pNo.noteEl.innerHTML, /\$0\.99 USD/, "US deve exibir aviso de taxa de serviço de ~$0.99");
  pNo.byId.get("tbCartCheckoutBtn").click();
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(pNo.fetchCalls[0].body.tracking, { utm_source: "google", utm_medium: "cpc" });

  // Sem TBBassConsent (fail-closed) -> não envia tracking
  const pFailClosed = runStoreIntlCheckoutHarness({
    locale: "en",
    search: "?utm_source=meta&fbclid=fb999",
    country: "FR",
    cartSeed: ["fender-ultra-2", "sadowsky-metroline"],
    consent: null
  });
  await new Promise((r) => setImmediate(r));
  assert.match(pFailClosed.noteEl.innerHTML, /5\.5%/);
  assert.doesNotMatch(pFailClosed.noteEl.innerHTML, /18[.,]80|18[.,]45|1[.,]04/);
  pFailClosed.byId.get("tbCartCheckoutBtn").click();
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(pFailClosed.fetchCalls[0].body.tracking, {});

  // Link direto do card [data-buy-ir] e botão do modal respeitam consentimento,
  // inclusive quando TBBassConsent (defer) só fica disponível antes de DOMContentLoaded
  const changeListeners = [];
  const cardBuy = { dataset: { buyIr: "fender-ultra-2" }, href: "https://pay.cakto.com.br/xt9fy3s?utm_source=meta&fbclid=stale" };
  let allowMkt = true;
  const consentDeferred = {
    canTrackMarketing: () => allowMkt,
    onChange: (cb) => changeListeners.push(cb),
    collectAllowedTracking: (s) => makeConsentMock(allowMkt).collectAllowedTracking(s),
    appendAllowedTracking: (u, s) => makeConsentMock(allowMkt).appendAllowedTracking(u, s)
  };
  const hLinks = runStoreIntlCheckoutHarness({
    locale: "pt-pt",
    search: "?utm_source=meta&utm_campaign=card_test&fbclid=fbcard",
    country: "PT",
    cartSeed: [],
    consent: null,
    cardBuyNodes: [cardBuy]
  });
  // Simula script consent-intl.js com defer carregando antes de DOMContentLoaded
  hLinks.win.TBBassConsent = consentDeferred;
  for (const fn of (hLinks.docListeners.get("DOMContentLoaded") || [])) fn();
  assert.equal(changeListeners.length, 1, "store-intl.js deve registrar onChange em DOMContentLoaded quando consent-intl.js usa defer");
  hLinks.win.openCardVideoModal("fender-ultra-2");
  const modalBuy = hLinks.doc.body.children[0].querySelector("#tbVideoModalBuyBtn");
  assert.match(modalBuy.href, /utm_source=meta/);
  // Revoga sem reload -> onChange remove fbclid e mantém apenas utm_* da URL atual
  allowMkt = false;
  changeListeners.forEach((cb) => cb({ marketing: false }));
  const revokedModalUrl = new URL(modalBuy.href);
  assert.equal(revokedModalUrl.searchParams.get("utm_source"), "meta");
  assert.equal(revokedModalUrl.searchParams.get("utm_campaign"), "card_test");
  assert.equal(revokedModalUrl.searchParams.get("fbclid"), null, "onChange deve remover fbclid do modal se marketing for revogado sem reload");
  const revokedCardUrl = new URL(cardBuy.href);
  assert.equal(revokedCardUrl.searchParams.get("utm_source"), "meta");
  assert.equal(revokedCardUrl.searchParams.get("utm_campaign"), "card_test");
  assert.equal(revokedCardUrl.searchParams.get("fbclid"), null, "onChange deve remover fbclid do card [data-buy-ir] se marketing for revogado sem reload");
});
