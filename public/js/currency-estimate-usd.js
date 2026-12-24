(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.TBBassCurrencyEstimateUSD = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const RATES_AS_OF = '2026-12-24';

  const COUNTRY_TO_CURRENCY = Object.freeze({
    // Eurozone (never non-Euro Lusophone countries such as AO, MZ, CV, GW, ST, TL)
    AT: 'EUR', BE: 'EUR', CY: 'EUR', DE: 'EUR', EE: 'EUR',
    ES: 'EUR', FI: 'EUR', FR: 'EUR', GR: 'EUR', HR: 'EUR',
    IE: 'EUR', IT: 'EUR', LT: 'EUR', LU: 'EUR', LV: 'EUR',
    MT: 'EUR', NL: 'EUR', PT: 'EUR', SI: 'EUR', SK: 'EUR',
    // Additional supported local currencies (no BRL on USD storefronts)
    GB: 'GBP',
    MX: 'MXN',
    CL: 'CLP',
    CO: 'COP',
    PE: 'PEN',
    CA: 'CAD',
    AU: 'AUD',
    CH: 'CHF',
    LI: 'CHF'
  });

  // Approximate mid-market rates for 1 USD as of 2026-12-24
  const RATES_PER_USD = Object.freeze({
    EUR: 0.94,
    GBP: 0.78,
    MXN: 19.95,
    CLP: 1013.5,
    COP: 3397.5,
    PEN: 3.49,
    CAD: 1.44,
    AUD: 1.54,
    CHF: 0.87
  });

  const ZERO_DECIMAL_CURRENCIES = new Set(['CLP', 'COP']);
  const ISO_COUNTRY_RE = /^[A-Z]{2}$/;
  const INTL_TAG_BY_LOCALE = { 'pt-pt': 'pt-PT', es: 'es-ES', en: 'en-US' };

  function normalizeCountry(raw) {
    if (typeof raw !== 'string') return null;
    const code = raw.trim().toUpperCase();
    return ISO_COUNTRY_RE.test(code) ? code : null;
  }

  function getCurrencyForCountry(countryCode) {
    const country = normalizeCountry(countryCode);
    if (!country) return null;
    const currency = COUNTRY_TO_CURRENCY[country];
    if (!currency || !RATES_PER_USD[currency]) return null;
    return Object.freeze({
      country,
      currency,
      rate: RATES_PER_USD[currency],
      asOf: RATES_AS_OF
    });
  }

  function resolvePreviewCountry(search, hostname) {
    const host = typeof hostname === 'string' ? hostname.trim().toLowerCase() : '';
    if (host !== 'localhost' && host !== '127.0.0.1') return null;
    if (typeof search !== 'string' || !search) return null;
    const params = new URLSearchParams(search);
    return normalizeCountry(params.get('tb_preview_country'));
  }

  function escapeHtml(value) {
    return String(value || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function formatEstimate(usdAmount, currencyInfo, locale) {
    if (!currencyInfo || typeof usdAmount !== 'number' || !Number.isFinite(usdAmount)) return '';
    const converted = usdAmount * currencyInfo.rate;
    const digits = ZERO_DECIMAL_CURRENCIES.has(currencyInfo.currency) ? 0 : 2;
    const intlTag = Object.hasOwn(INTL_TAG_BY_LOCALE, locale) ? INTL_TAG_BY_LOCALE[locale] : 'en-US';
    try {
      const formatted = new Intl.NumberFormat(intlTag, {
        style: 'currency',
        currency: currencyInfo.currency,
        minimumFractionDigits: digits,
        maximumFractionDigits: digits
      }).format(converted);
      return `≈ ${formatted}`;
    } catch (_err) {
      return `≈ ${converted.toFixed(digits)} ${currencyInfo.currency}`;
    }
  }

  function formatEstimateLabel(usdAmount, currencyInfo, locale) {
    const est = formatEstimate(usdAmount, currencyInfo, locale);
    if (!est) return '';
    if (locale === 'pt-pt') return `${est} (estimativa)`;
    if (locale === 'es') return `${est} (aprox.)`;
    return `${est} (est.)`;
  }

  function getBannerNote(currencyInfo, locale) {
    if (!currencyInfo || typeof currencyInfo.currency !== 'string') return '';
    const rawCur = currencyInfo.currency.trim().toUpperCase();
    if (!Object.hasOwn(RATES_PER_USD, rawCur)) return '';
    const cur = escapeHtml(rawCur);
    const dt = escapeHtml(String(currencyInfo.asOf || RATES_AS_OF));
    if (locale === 'pt-pt') {
      return `Preços oficiais em <strong>USD</strong>. Os valores em <strong>${cur}</strong> (≈) são apenas uma estimativa pela taxa de referência de ${dt}. No checkout, a conversão é automática para <strong>${cur}</strong> quando disponível (exceto <strong>PayPal</strong>, cobrado em USD) e qualquer IVA aplicável aparece antes de pagar.`;
    }
    if (locale === 'es') {
      return `Precios oficiales en <strong>USD</strong>. Los importes en <strong>${cur}</strong> (≈) son una estimación aproximada según la referencia del ${dt}. En el checkout, la conversión es automática a <strong>${cur}</strong> cuando esté disponible (excepto <strong>PayPal</strong>, cobrado en USD) y cualquier impuesto local aparece antes de pagar.`;
    }
    return `Official prices are charged in <strong>USD</strong>. <strong>${cur}</strong> amounts (≈) are approximate estimates based on ${dt} reference rates. Checkout converts automatically to <strong>${cur}</strong> when available (except <strong>PayPal</strong>, charged in USD) and any local tax/VAT is shown before payment.`;
  }

  async function fetchCountryCode(options) {
    const opts = options || {};
    const search = typeof opts.search === 'string' ? opts.search : (typeof globalThis.location !== 'undefined' ? globalThis.location.search : '');
    const hostname = typeof opts.hostname === 'string' ? opts.hostname : (typeof globalThis.location !== 'undefined' ? globalThis.location.hostname : '');
    const preview = resolvePreviewCountry(search, hostname);
    if (preview) return preview;

    const fetchImpl = opts.fetchImpl || (typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null);
    if (!fetchImpl) return null;

    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timeoutId = controller ? setTimeout(() => controller.abort(), opts.timeoutMs || 2500) : null;
    try {
      const res = await fetchImpl('/api/geo', {
        cache: 'no-store',
        signal: controller ? controller.signal : undefined
      });
      if (!res || !res.ok) return null;
      const data = await res.json();
      return normalizeCountry(data && data.country);
    } catch (_err) {
      return null;
    } finally {
      if (timeoutId !== null) clearTimeout(timeoutId);
    }
  }

  return {
    RATES_AS_OF,
    COUNTRY_TO_CURRENCY,
    RATES_PER_USD,
    getCurrencyForCountry,
    resolvePreviewCountry,
    formatEstimate,
    formatEstimateLabel,
    getBannerNote,
    fetchCountryCode
  };
});
