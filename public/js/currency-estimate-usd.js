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

  const RATES_AS_OF = '2026-12-25';
  const CHECKOUT_FX_EXPIRES_AT = '2026-12-28T02:20:00Z';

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

  // Reference conversion rates for 1 USD as of 2026-12-25.
  // EUR reflects checkout fx.rate 0.99107016 * 6% spread (~1.0503, rounded to 1.05) verified across all
  // 20 Eurozone countries in live checkout HTML (expires 2026-12-28T02:20:00Z). Excludes service fee and local VAT/IVA.
  // Non-EUR entries remain approximate mid-market references (before checkout spread, fee, and local tax).
  const RATES_PER_USD = Object.freeze({
    EUR: 1.05,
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

  function getCountryNote(countryCode, locale) {
    const country = normalizeCountry(countryCode);
    if (country === 'US') {
      if (locale === 'pt-pt') {
        return 'Preços oficiais cobrados em <strong>USD</strong>. O checkout com cartão acrescenta uma taxa de serviço da plataforma (cerca de <strong>0,99 USD</strong> observados em 15,90 USD; sem imposto local configurado em 2026-12-25). O <strong>PayPal</strong> cobra em USD e o total final aparece antes de pagar.';
      }
      if (locale === 'es') {
        return 'Precios oficiales cobrados en <strong>USD</strong>. El checkout con tarjeta añade una tarifa de servicio de la plataforma (unos <strong>0,99 USD</strong> observados en 15,90 USD; sin impuesto local configurado el 2026-12-25). <strong>PayPal</strong> cobra en USD y el total final aparece antes de pagar.';
      }
      return 'Official prices are charged in <strong>USD</strong>. Card checkout adds a platform service fee (about <strong>$0.99 USD</strong> observed on $15.90 checkout; no local tax configured on 2026-12-25). <strong>PayPal</strong> charges in USD. You see the final total before you pay.';
    }
    const info = getCurrencyForCountry(country);
    if (!info) return '';
    return getBannerNote(info, locale);
  }

  function getBannerNote(currencyInfo, locale) {
    if (!currencyInfo || typeof currencyInfo.currency !== 'string') return '';
    const rawCur = currencyInfo.currency.trim().toUpperCase();
    if (!Object.hasOwn(RATES_PER_USD, rawCur)) return '';
    const country = normalizeCountry(currencyInfo.country);
    const cur = escapeHtml(rawCur);
    const dt = escapeHtml(String(currencyInfo.asOf || RATES_AS_OF));

    if (locale === 'pt-pt' && country === 'PT') {
      return `Preços oficiais em <strong>USD</strong>. Os valores em <strong>EUR</strong> (≈) usam a referência de conversão de ${dt} (inclui margem de câmbio de 6%; expira em 2026-12-28, sem taxa de serviço nem IVA). No cartão, o checkout de Portugal mostrou cerca de <strong>1,04 €</strong> de taxa de serviço e <strong>6% de IVA</strong> (ex.: 15,90 USD ≈ <strong>18,80 €</strong> no total). O <strong>PayPal</strong> cobra em USD.`;
    }
    if (locale === 'es' && country === 'ES') {
      return `Precios oficiales en <strong>USD</strong>. Los importes en <strong>EUR</strong> (≈) usan la referencia de conversión del ${dt} (incluye margen de cambio del 6%; expira el 2026-12-28, sin tarifa de servicio ni IVA). En tarjeta, el checkout de España mostró unos <strong>1,04 €</strong> de tarifa de servicio y <strong>4% de IVA</strong> (ej.: 15,90 USD ≈ <strong>18,45 €</strong> en total). <strong>PayPal</strong> cobra en USD.`;
    }
    if (locale === 'en' && country === 'FR') {
      return `Official prices are charged in <strong>USD</strong>. <strong>EUR</strong> amounts (≈) reflect the ${dt} checkout conversion reference (includes 6% FX spread; expires 2026-12-28) and exclude any platform service fee and French <strong>VAT</strong> (5.5% in checkout config on ${dt}). <strong>PayPal</strong> charges in USD. The final total appears before payment.`;
    }
    if (rawCur === 'EUR') {
      if (locale === 'pt-pt') {
        return `Preços oficiais em <strong>USD</strong>. Os valores em <strong>EUR</strong> (≈) são estimativas pela referência de conversão de ${dt} (inclui margem de câmbio de 6%; expira em 2026-12-28), antes da taxa de serviço e do <strong>IVA</strong> aplicável ao teu país (varia entre 0% e 24% na zona euro). O <strong>PayPal</strong> cobra em USD e o total final aparece antes de pagar.`;
      }
      if (locale === 'es') {
        return `Precios oficiales en <strong>USD</strong>. Los importes en <strong>EUR</strong> (≈) son estimaciones según la referencia de conversión del ${dt} (incluye margen de cambio del 6%; expira el 2026-12-28), antes de la tarifa de servicio y del <strong>IVA</strong> aplicable a tu país (varía entre 0% y 24% en la zona euro). <strong>PayPal</strong> cobra en USD y el total final aparece antes de pagar.`;
      }
      return `Official prices are charged in <strong>USD</strong>. <strong>EUR</strong> amounts (≈) use the ${dt} checkout conversion reference (includes 6% FX spread; expires 2026-12-28) and exclude any platform service fee and country-specific <strong>VAT</strong> (varies from 0% to 24% across the Eurozone). <strong>PayPal</strong> charges in USD and the final total appears before payment.`;
    }
    if (locale === 'pt-pt') {
      return `Preços oficiais em <strong>USD</strong>. Os valores em <strong>${cur}</strong> (≈) são estimativas aproximadas pela referência de ${dt}, antes de eventual margem de câmbio, taxa de serviço e imposto/IVA aplicável ao teu país. No checkout, a conversão é automática para <strong>${cur}</strong> quando disponível (exceto <strong>PayPal</strong>, cobrado em USD) e o total final aparece antes de pagar.`;
    }
    if (locale === 'es') {
      return `Precios oficiales en <strong>USD</strong>. Los importes en <strong>${cur}</strong> (≈) son estimaciones aproximadas según la referencia del ${dt}, antes de eventual margen de cambio, tarifa de servicio e impuesto/IVA local. En el checkout, la conversión es automática a <strong>${cur}</strong> cuando esté disponible (excepto <strong>PayPal</strong>, cobrado en USD) y el total final aparece antes de pagar.`;
    }
    return `Official prices are charged in <strong>USD</strong>. <strong>${cur}</strong> amounts (≈) are approximate estimates based on ${dt} reference rates, before any checkout FX spread, platform service fee, and local tax/VAT. Checkout converts automatically to <strong>${cur}</strong> when available (except <strong>PayPal</strong>, charged in USD) and the final total appears before payment.`;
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
    CHECKOUT_FX_EXPIRES_AT,
    COUNTRY_TO_CURRENCY,
    RATES_PER_USD,
    getCurrencyForCountry,
    resolvePreviewCountry,
    formatEstimate,
    formatEstimateLabel,
    getCountryNote,
    getBannerNote,
    fetchCountryCode
  };
});
