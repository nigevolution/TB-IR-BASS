# Intl Currency Estimate & Tracking Parity — Short Design

**Date:** 2026-12-24
**Base commit:** `b20c460` (`feat/redesign-pos-natal-preview`, scheduled for `2026-12-26 03:00 UTC`)
**Branch / Worktree:** `feat/intl-currency-estimate` (`.worktrees/intl-currency-estimate`)

## Intent
Visitors in Portugal (and Eurozone / UK / LatAm) browsing `/pt-pt/`, `/en/`, and `/es/` see prices only in `USD`, risking hesitation before reaching the Cakto checkout where local currency conversion happens automatically. At the same time, `/en/`, `/es/`, and `/pt-pt/` already carry Meta Pixel `3042810826051489`, GA4 `G-FNRVG1V5MC`, and Google Ads `AW-18480330357`, but lack the BR UTMify scripts (`utms/latest.js` and `pixel.js`).

## Goals / Non-Goals / Anti-Goals
- **Goals:** Show an approximate local currency estimate (`≈ ...`) alongside official `USD` prices on `/pt-pt/`, `/en/`, and `/es/` based on visitor country (`GET /api/geo` Netlify Edge Function), keeping `USD` as source of truth and clarifying that PayPal charges `USD` and exact total/VAT appears at checkout; add BR-matching UTMify scripts to `/en/`, `/es/`, `/pt-pt/`.
- **Non-Goals:** No edits to `main` (`10f4155`), no edits to `b20c460` worktree, no push/deploy before `2026-12-26 03:00 UTC`, no changes to BR storefront/cart/checkout, no paid/external FX APIs, no Meta CAPI token in client HTML/JS.
- **Anti-Goals:** Never show `EUR` to non-Euro Lusophone visitors (`AO`, `MZ`, `CV`, `GW`, `ST`, `TL`); never show `BRL` on USD storefronts; never alter checkout amounts or `calculateUsdCartPricing`; never allow `?tb_preview_country` outside `localhost`/`127.0.0.1`.

## Approaches Considered
- **A (Chosen):** Keep `USD` primary + add same-origin `GET /api/geo` + versioned approximate rate table (`asOf: "2026-12-24"`) displaying `≈` local estimate for supported countries across `/pt-pt/`, `/en/`, `/es/` (leaving `US`, `BR`, `AO`/`MZ`/`CV`/`GW`/`ST`/`TL`, and unknown as pure `USD`). Zero CSP expansion, zero external latency, accurate per country.
- **B (Rejected):** Hardcode `≈ €` for all `/pt-pt/` visitors — wrong for Angola/Mozambique/Cape Verde and misses `ES`/`GB`/`MX`.
- **C (Rejected):** Manual currency switcher dropdown — extra UI complexity and maintenance without clear need.

## Builder Choices
- **Edge endpoint:** `netlify/edge-functions/geo-context.ts` mapped to `/api/geo` (`Cache-Control: private, no-store, max-age=0`).
- **Rate source:** Static versioned table in `public/js/currency-estimate-usd.js` (`asOf: "2026-12-24"` from mid-market reference rates).
- **Preview hook:** `?tb_preview_country=XX` allowed strictly when `hostname === "localhost" || hostname === "127.0.0.1"`.
