/* TB-BASS IR - Consentimento único internacional (/pt-pt/, /es/ e /en/)
   Opt-in obrigatório em TODOS os países (inclusive EUA: EUA_SEM_AVISO = false).
   Global Privacy Control (GPC) desliga marketing mesmo com preferências salvas.
   Substitui os rastreadores estáticos do <head> sem interferir no carrinho ou entrega. */
(function () {
  "use strict";

  var CHAVE = "tb_consent_v1";
  var VERSAO = 1;
  var VALIDADE_DIAS = 180;
  var EUA_SEM_AVISO = false; // opt-in obrigatório em todos os países, inclusive EUA
  var META_PIXEL = "3042810826051489";
  var GA4 = "G-FNRVG1V5MC";
  var GOOGLE_ADS = "AW-18480330357";
  var ALWAYS_ALLOWED_UTM_KEYS = [
    "utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content"
  ];
  var MARKETING_CLICK_ID_KEYS = [
    "fbclid", "gclid", "gbraid", "wbraid", "sck"
  ];
  // Inclui nomes de chaves antigas apenas para limpeza ao recusar/revogar ou com GPC ativo.
  var STORAGE_MARKETING_RE = /^(_gcl|_fb|utmify|lastExternalReferrer|lead$|lead-(?:google|kwai|outbrain|taboola|tiktok|meta)|tb_(?:gclid|gbraid|wbraid|fbclid|utm_|sck))/i;
  var STORAGE_ANALYTICS_RE = /^(_ga|_gid|_gat|tb_ga_)/i;
  var COOKIE_MARKETING_RE = /^(_fb|_gcl|utmify)/i;
  var COOKIE_ANALYTICS_RE = /^(_ga|_gid|_gat)/i;

  var TEXTOS = {
    pt: {
      titulo: "Preferências de cookies",
      texto: "Usamos cookies da Google e da Meta para medir visitas e anúncios. Só são ativados se aceitares. Podes mudar de ideia quando quiseres.",
      url: "/pt-pt/privacidade/",
      politica: "Política de privacidade",
      estatistica: "<b>Estatística:</b> Google Analytics, para perceber como o site é usado.",
      marketing: "<b>Marketing:</b> Meta e Google Ads, para medir e mostrar anúncios.",
      gpcAviso: "O sinal Global Privacy Control (GPC) do teu navegador está ativo e mantém o marketing desativado.",
      recusar: "Recusar",
      aceitar: "Aceitar",
      personalizar: "Personalizar",
      guardar: "Guardar escolha",
      preferencias: "Preferências de cookies"
    },
    es: {
      titulo: "Preferencias de cookies",
      texto: "Usamos cookies de Google y Meta para medir visitas y anuncios. Solo se activan si las aceptas. Puedes cambiar de opinión cuando quieras.",
      url: "/es/privacidad/",
      politica: "Política de privacidad",
      estatistica: "<b>Estadística:</b> Google Analytics, para saber cómo se usa el sitio.",
      marketing: "<b>Marketing:</b> Meta y Google Ads, para medir y mostrar anuncios.",
      gpcAviso: "La señal Global Privacy Control (GPC) de tu navegador está activa y mantiene el marketing desactivado.",
      recusar: "Rechazar",
      aceitar: "Aceptar",
      personalizar: "Personalizar",
      guardar: "Guardar elección",
      preferencias: "Preferencias de cookies"
    },
    en: {
      titulo: "Cookie preferences",
      texto: "We use Google and Meta cookies to measure visits and ads. They only turn on if you accept. You can change your mind at any time.",
      url: "/en/privacy/",
      politica: "Privacy policy",
      estatistica: "<b>Statistics:</b> Google Analytics, to understand how the site is used.",
      marketing: "<b>Marketing:</b> Meta and Google Ads, to measure and show ads.",
      gpcAviso: "Your browser's Global Privacy Control (GPC) signal is on, so marketing stays disabled.",
      recusar: "Reject",
      aceitar: "Accept",
      personalizar: "Customize",
      guardar: "Save choice",
      preferencias: "Your privacy choices"
    }
  };

  var langKey = String((document.documentElement && document.documentElement.lang) || "pt").slice(0, 2).toLowerCase();
  var T = TEXTOS[langKey] || TEXTOS.en;

  var ativo = null;
  var carregado = { google: false, meta: false };
  var listeners = [];

  function isGpcActive() {
    try {
      return Boolean(window.navigator && window.navigator.globalPrivacyControl === true);
    } catch (_e) {
      return false;
    }
  }

  function efetivo(choice) {
    if (!choice) return { estatistica: false, marketing: false };
    return {
      estatistica: Boolean(choice.estatistica),
      marketing: isGpcActive() ? false : Boolean(choice.marketing)
    };
  }

  function ler() {
    try {
      var raw = window.localStorage.getItem(CHAVE);
      if (!raw) return null;
      var c = JSON.parse(raw);
      if (!c || typeof c !== "object") return null;
      if (typeof c.estatistica !== "boolean" || typeof c.marketing !== "boolean") return null;
      if (typeof c.data !== "number" || !Number.isFinite(c.data)) return null;
      var now = Date.now();
      if (c.data > now + 60000) return null;
      if (now - c.data > VALIDADE_DIAS * 864e5) return null;
      return {
        v: VERSAO,
        estatistica: c.estatistica,
        marketing: c.marketing,
        data: c.data
      };
    } catch (_e) {
      return null;
    }
  }

  function guardar(estatistica, marketing) {
    var eff = efetivo({ estatistica: estatistica, marketing: marketing });
    var c = {
      v: VERSAO,
      estatistica: eff.estatistica,
      marketing: eff.marketing,
      data: Date.now()
    };
    try {
      window.localStorage.setItem(CHAVE, JSON.stringify(c));
    } catch (_e) {}
    return c;
  }

  function emitChange() {
    var state = api.getState();
    for (var i = 0; i < listeners.length; i += 1) {
      try { listeners[i](state); } catch (_e) {}
    }
  }

  function script(src, attrs) {
    var s = document.createElement("script");
    s.async = true;
    s.src = src;
    var keys = Object.keys(attrs || {});
    for (var i = 0; i < keys.length; i += 1) {
      s.setAttribute(keys[i], attrs[keys[i]]);
    }
    document.head.appendChild(s);
  }

  function google(c) {
    if (carregado.google) return;
    carregado.google = true;
    window.dataLayer = window.dataLayer || [];
    window.gtag = function () { window.dataLayer.push(arguments); };
    var mkt = c.marketing ? "granted" : "denied";
    window.gtag("consent", "default", {
      ad_storage: mkt,
      ad_user_data: mkt,
      ad_personalization: mkt,
      analytics_storage: c.estatistica ? "granted" : "denied"
    });
    window.gtag("js", new Date());
    if (c.estatistica) window.gtag("config", GA4);
    if (c.marketing) window.gtag("config", GOOGLE_ADS);
    script("https://www.googletagmanager.com/gtag/js?id=" + (c.estatistica ? GA4 : GOOGLE_ADS));
  }

  function meta() {
    if (carregado.meta) return;
    carregado.meta = true;
    !function (f, b, e, v, n, t, s) {
      if (f.fbq) return;
      n = f.fbq = function () {
        n.callMethod ? n.callMethod.apply(n, arguments) : n.queue.push(arguments);
      };
      if (!f._fbq) f._fbq = n;
      n.push = n;
      n.loaded = true;
      n.version = "2.0";
      n.queue = [];
      t = b.createElement(e);
      t.async = true;
      t.src = v;
      s = b.getElementsByTagName(e)[0];
      s.parentNode.insertBefore(t, s);
    }(window, document, "script", "https://connect.facebook.net/en_US/fbevents.js");
    window.fbq("init", META_PIXEL);
    window.fbq("track", "PageView");
    window.fbq("track", "ViewContent");
  }

  function clearCookiesByRegex(re) {
    var host = String((window.location && window.location.hostname) || "");
    var cleanHost = host.replace(/^www\./, "");
    var parts = cleanHost.split(".");
    var domains = ["", host, "." + cleanHost];
    if (parts.length > 2) {
      domains.push("." + parts.slice(-2).join("."));
    }
    var rawCookies = String(document.cookie || "");
    if (!rawCookies) return;
    rawCookies.split(";").forEach(function (pair) {
      var name = pair.split("=")[0].trim();
      if (!name || !re.test(name)) return;
      domains.forEach(function (d) {
        document.cookie = name + "=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/" + (d ? "; domain=" + d : "");
      });
    });
  }

  function clearStorageByRegex(re) {
    ["localStorage", "sessionStorage"].forEach(function (kind) {
      try {
        var st = window[kind];
        if (!st) return;
        var toRemove = [];
        for (var i = 0; i < st.length; i += 1) {
          var k = st.key(i);
          if (k && k !== CHAVE && k !== "tbbass_cart_usd_v1" && k !== "tbbass_cart_v1" && k !== "tb_lang" && re.test(k)) {
            toRemove.push(k);
          }
        }
        for (var j = 0; j < toRemove.length; j += 1) {
          st.removeItem(toRemove[j]);
        }
      } catch (_e) {}
    });
  }

  function apagarRastros(removeAnalytics, removeMarketing) {
    if (removeMarketing) {
      clearCookiesByRegex(COOKIE_MARKETING_RE);
      clearStorageByRegex(STORAGE_MARKETING_RE);
    }
    if (removeAnalytics) {
      clearCookiesByRegex(COOKIE_ANALYTICS_RE);
      clearStorageByRegex(STORAGE_ANALYTICS_RE);
    }
  }

  function aplicar(choice) {
    var eff = efetivo(choice);
    ativo = eff;
    if (isGpcActive()) {
      apagarRastros(false, true);
    }
    if (eff.estatistica || eff.marketing) {
      google(eff);
    }
    if (eff.marketing) {
      meta();
    }
    emitChange();
  }

  function collectAllowedTracking(searchString) {
    var allowClickIds = api.canTrackMarketing();
    var allowedKeys = allowClickIds
      ? ALWAYS_ALLOWED_UTM_KEYS.concat(MARKETING_CLICK_ID_KEYS)
      : ALWAYS_ALLOWED_UTM_KEYS;
    var out = {};
    try {
      var params = new URLSearchParams(typeof searchString === "string" ? searchString : (window.location.search || ""));
      for (var i = 0; i < allowedKeys.length; i += 1) {
        var key = allowedKeys[i];
        var val = params.get(key);
        if (val) out[key] = String(val).slice(0, 200);
      }
    } catch (_e) {}
    return out;
  }

  function appendAllowedTracking(rawUrl, searchString) {
    if (!rawUrl) return rawUrl;
    var tracking = collectAllowedTracking(searchString);
    var keys = Object.keys(tracking);
    if (keys.length === 0) return rawUrl;
    try {
      var url = new URL(rawUrl);
      for (var i = 0; i < keys.length; i += 1) {
        var k = keys[i];
        if (!url.searchParams.has(k)) url.searchParams.set(k, tracking[k]);
      }
      return url.href;
    } catch (_e) {
      return rawUrl;
    }
  }

  function utmsNoCheckout(ev) {
    var target = ev && ev.target;
    var a = target && target.closest ? target.closest('a[href*="pay.cakto.com.br"]') : null;
    if (!a) return;
    var nextHref = appendAllowedTracking(a.href, window.location.search);
    if (nextHref !== a.href) a.href = nextHref;
  }

  function pais(pronto) {
    var respondeu = false;
    function fim(codigo) {
      if (!respondeu) {
        respondeu = true;
        pronto(codigo);
      }
    }
    setTimeout(function () { fim(null); }, 1500);
    try {
      fetch("/api/geo", { cache: "no-store" })
        .then(function (r) { return r && r.ok ? r.json() : null; })
        .then(function (d) { fim(d && d.country ? String(d.country).toUpperCase() : null); })
        .catch(function () { fim(null); });
    } catch (_e) {
      fim(null);
    }
  }

  var api = {
    EUA_SEM_AVISO: EUA_SEM_AVISO,
    STORAGE_KEY: CHAVE,
    isGpcActive: isGpcActive,
    canTrackAnalytics: function () {
      return Boolean(ativo && ativo.estatistica);
    },
    canTrackMarketing: function () {
      return Boolean(!isGpcActive() && ativo && ativo.marketing);
    },
    getState: function () {
      var saved = ler();
      return {
        decided: Boolean(saved),
        estatistica: api.canTrackAnalytics(),
        marketing: api.canTrackMarketing(),
        gpc: isGpcActive(),
        euaSemAviso: EUA_SEM_AVISO
      };
    },
    collectAllowedTracking: collectAllowedTracking,
    appendAllowedTracking: appendAllowedTracking,
    onChange: function (cb) {
      if (typeof cb === "function") listeners.push(cb);
    },
    openPreferences: null
  };
  window.TBBassConsent = api;

  var CSS =
    "#tbc{position:fixed;left:16px;right:16px;bottom:16px;max-width:600px;z-index:2147483000;" +
    "background:#141212;color:#f4efe8;border:1px solid #6b6259;border-radius:16px;padding:18px;" +
    "box-shadow:0 12px 40px rgba(0,0,0,.55);font-size:15px;font-weight:400;line-height:1.5;" +
    "font-family:'Plus Jakarta Sans',system-ui,-apple-system,sans-serif}" +
    "#tbc[hidden]{display:none}" +
    "#tbc h2{font-size:17px;line-height:1.3;margin:0 0 6px;font-weight:700;color:#fff}" +
    "#tbc p{margin:0 0 12px;color:#e6e1d9}" +
    "#tbc a{color:#ffc48f;text-decoration:underline}" +
    "#tbc .tbc-gpc{font-size:13px;padding:8px 10px;border-radius:8px;background:#1e2430;border:1px solid #4a5568;color:#e2e8f0;margin:0 0 12px}" +
    "#tbc .tbc-gpc[hidden]{display:none}" +
    "#tbc .l{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px}" +
    "@media(max-width:480px){#tbc .l{grid-template-columns:1fr}}" +
    "#tbc .l button{min-height:46px;padding:10px 12px;border-radius:10px;border:1px solid #d4d8e5;" +
    "background:#1f222d;color:#f6f7fb;font-size:15px;font-weight:600;line-height:1.2;font-family:inherit;cursor:pointer}" +
    "#tbc .l button:hover{border-color:#ff9436;background:#272b38}" +
    "#tbc button:focus-visible,#tbc input:focus-visible,#tbc-abrir:focus-visible{outline:3px solid #fff;outline-offset:2px}" +
    "#tbc label{display:flex;gap:10px;align-items:flex-start;margin:0 0 10px;color:#f4efe8}" +
    "#tbc input{width:20px;height:20px;margin:2px 0 0;accent-color:#ff9436;flex:none}" +
    "#tbc input:disabled{opacity:.55;cursor:not-allowed}" +
    "#tbc-abrir{display:block;margin:16px auto;background:none;border:0;color:inherit;text-decoration:underline;" +
    "font-size:14px;font-weight:400;line-height:1.4;font-family:inherit;cursor:pointer;padding:10px}";

  function iniciar() {
    var estilo = document.createElement("style");
    estilo.textContent = CSS;
    document.head.appendChild(estilo);

    var caixa = document.createElement("section");
    caixa.id = "tbc";
    caixa.hidden = true;
    caixa.setAttribute("role", "dialog");
    caixa.setAttribute("aria-modal", "false");
    caixa.setAttribute("aria-labelledby", "tbc-t");
    caixa.setAttribute("aria-describedby", "tbc-d");
    caixa.innerHTML =
      '<h2 id="tbc-t">' + T.titulo + "</h2>" +
      '<p id="tbc-d">' + T.texto + ' <a href="' + T.url + '">' + T.politica + "</a></p>" +
      '<p id="tbc-gpc-note" class="tbc-gpc" hidden>' + T.gpcAviso + "</p>" +
      '<div id="tbc-op" hidden>' +
      '<label><input type="checkbox" id="tbc-e"><span>' + T.estatistica + "</span></label>" +
      '<label><input type="checkbox" id="tbc-m"><span>' + T.marketing + "</span></label>" +
      "</div>" +
      '<div class="l">' +
      '<button type="button" id="tbc-nao">' + T.recusar + "</button>" +
      '<button type="button" id="tbc-per" aria-expanded="false">' + T.personalizar + "</button>" +
      '<button type="button" id="tbc-sim">' + T.aceitar + "</button>" +
      "</div>";
    document.body.appendChild(caixa);

    var byId = function (id) { return document.getElementById(id); };

    function syncGpcControls() {
      var gpcOn = isGpcActive();
      var gpcNote = byId("tbc-gpc-note");
      var mInput = byId("tbc-m");
      if (gpcNote) gpcNote.hidden = !gpcOn;
      if (mInput) {
        mInput.disabled = gpcOn;
        if (gpcOn) mInput.checked = false;
      }
    }

    function decidir(estatistica, marketing) {
      var antes = ativo || efetivo(ler());
      var c = guardar(estatistica, marketing);
      var depois = efetivo(c);
      caixa.hidden = true;
      var retirouStat = Boolean(antes && antes.estatistica && !depois.estatistica);
      var retirouMkt = Boolean(antes && antes.marketing && !depois.marketing);
      var mudou = Boolean(antes && (antes.estatistica !== depois.estatistica || antes.marketing !== depois.marketing));
      if (!depois.estatistica || !depois.marketing) {
        apagarRastros(!depois.estatistica, !depois.marketing);
      }
      if (mudou && (carregado.google || carregado.meta || retirouStat || retirouMkt)) {
        window.location.reload();
        return;
      }
      aplicar(c);
    }

    function openPreferences() {
      var c = ler() || ativo || { estatistica: false, marketing: false };
      var eff = efetivo(c);
      byId("tbc-e").checked = eff.estatistica;
      byId("tbc-m").checked = eff.marketing;
      syncGpcControls();
      byId("tbc-op").hidden = false;
      byId("tbc-per").textContent = T.guardar;
      byId("tbc-per").setAttribute("aria-expanded", "true");
      caixa.hidden = false;
      byId("tbc-nao").focus();
    }
    api.openPreferences = openPreferences;

    byId("tbc-sim").onclick = function () { decidir(true, true); };
    byId("tbc-nao").onclick = function () { decidir(false, false); };
    byId("tbc-per").onclick = function () {
      if (byId("tbc-op").hidden) {
        var eff = efetivo(ler() || ativo || { estatistica: false, marketing: false });
        byId("tbc-e").checked = eff.estatistica;
        byId("tbc-m").checked = eff.marketing;
        syncGpcControls();
        byId("tbc-op").hidden = false;
        this.textContent = T.guardar;
        this.setAttribute("aria-expanded", "true");
      } else {
        decidir(byId("tbc-e").checked, byId("tbc-m").checked);
      }
    };

    var abrir = document.createElement("button");
    abrir.type = "button";
    abrir.id = "tbc-abrir";
    abrir.textContent = T.preferencias;
    abrir.onclick = openPreferences;
    (document.querySelector("footer") || document.body).appendChild(abrir);

    document.addEventListener("click", utmsNoCheckout, true);
    document.addEventListener("keydown", function (ev) {
      if (ev && ev.key === "Escape" && !caixa.hidden) {
        // Escape nunca grava aceite; apenas oculta o diálogo mantendo o estado negado/atual.
        caixa.hidden = true;
      }
    });

    syncGpcControls();

    var saved = ler();
    if (saved) {
      aplicar(saved);
      return;
    }

    // Opt-in global obrigatório (EUA_SEM_AVISO = false): exibe o banner imediatamente sem fetch /api/geo redundante.
    if (!EUA_SEM_AVISO) {
      caixa.hidden = false;
      return;
    }

    pais(function (codigo) {
      if (codigo === "US") {
        aplicar({ estatistica: true, marketing: !isGpcActive() });
      } else {
        caixa.hidden = false;
      }
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", iniciar);
  } else {
    iniciar();
  }
})();
