# Intl Currency Estimate & UTMify Parity Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add automatic local currency estimates (`≈`) alongside official `USD` prices on `/pt-pt/`, `/en/`, and `/es/` via a same-origin Netlify Edge geo endpoint, plus add UTMify tracking parity (without any CAPI secret) in an isolated branch based on `b20c460`.

**Architecture:** A minimal Netlify Edge Function (`/api/geo`) exposes `{ country }` from `context.geo.country.code`. A pure UMD helper (`public/js/currency-estimate-usd.js`) maps supported countries to dated approximate mid-market FX rates (`asOf: "2026-12-24"`) and formats localized `≈` estimates. `public/js/store-intl.js` renders `USD` synchronously and enhances cards, kit meter, cart, sticky bar, video modal, and price note once `/api/geo` resolves (failing silently to `USD`).

**Tech Stack:** Vanilla JS (UMD), Netlify Edge Functions (TypeScript), Node.js `node:test`, static HTML/CSS.

**Spec:** `docs/superpowers/specs/2026-12-24-intl-currency-estimate-design.md`

## Global Constraints
- Base commit: `b20c460` — NEVER modify `main` (`10f4155`), `preview-redesign-pos-natal`, or Oracle VM timer.
- No push, no merge, no Netlify deploy before `2026-12-26 03:00 UTC`.
- Official prices and checkout calculations remain 100% `USD` (`cart-core-usd.js` untouched).
- `?tb_preview_country` works strictly on `localhost` / `127.0.0.1`.
- Never place any Meta Conversion API token in client HTML/JS.
- Never show `EUR` for `AO`/`MZ`/`CV`/`GW`/`ST`/`TL` or `BRL` on USD storefronts.

## Review Focus
1. Missing/timeout/error `/api/geo` response must fall back silently to pure `USD` with zero console errors or broken layout.
2. `?tb_preview_country=PT` on `tbbassir.com.br` (non-localhost) must be ignored completely.
3. Lusophone non-Euro countries (`AO`, `MZ`, `CV`) and `BR`/`US` must return `null` (pure `USD`, never `EUR` or `BRL`).
4. Multi-item cart totals, savings, sticky bar, and video modal price must update consistently when country resolves — including when items are added before or after `/api/geo` returns.
5. `public/index.html`, `public/js/cart-core.js`, `public/js/cart-core-usd.js`, and 21 SEO pages must remain byte-for-byte unchanged (`git diff b20c460 --stat`).

---

### Task 1: Geo Edge Function (`geo-context.ts`) & Currency Helper (`currency-estimate-usd.js`)

**Files:**
- Create: `netlify/edge-functions/geo-context.ts`
- Modify: `netlify.toml` (add `[[edge_functions]]` entry for `geo-context` on `/api/geo`)
- Create: `public/js/currency-estimate-usd.js`
- Test: `tests/currency-estimate-usd.test.mjs`

**Interfaces:**
- Produces `geo-context.ts`: `resolveGeoCountry(code?: string | null): string | null` and default handler returning `{ country: string | null }` JSON with `Cache-Control: private, no-store, max-age=0`.
- Produces `currency-estimate-usd.js` (`TBBassCurrencyEstimateUSD`): `RATES_AS_OF`, `getCurrencyForCountry(countryCode)`, `resolvePreviewCountry(search, hostname)`, `formatEstimate(usdAmount, currencyInfo, locale)`, `formatEstimateLabel(usdAmount, currencyInfo, locale)`, `getBannerNote(currencyInfo, locale)`, `fetchCountryCode(options)`.

- [ ] **Step 1:** Write failing unit tests in `tests/currency-estimate-usd.test.mjs` covering Eurozone (`PT`, `ES`, `DE`), `GB`, `MX`, `CL`, `CO`, `PE`, `CA`, `AU`, `CH`, Lusophone non-Euro (`AO`, `MZ`, `CV`), `US`, `BR`, unknown/null, `resolvePreviewCountry` localhost guard, formatting, banner note, `fetchCountryCode` timeout/error fallback, and `geo-context.ts` JSON/headers contract.
- [ ] **Step 2:** Run `node --test tests/currency-estimate-usd.test.mjs` — confirm RED (missing modules).
- [ ] **Step 3:** Implement minimal `netlify/edge-functions/geo-context.ts`, register in `netlify.toml`, and implement `public/js/currency-estimate-usd.js`.
- [ ] **Step 4:** Run `node --test tests/currency-estimate-usd.test.mjs` — confirm GREEN.

### Task 2: Storefront Integration (`store-intl.js` + `/pt-pt/`, `/en/`, `/es/` HTML & UTMify Parity)

**Files:**
- Modify: `public/js/store-intl.js`
- Modify: `public/pt-pt/index.html`, `public/en/index.html`, `public/es/index.html`
- Test: `tests/intl-currency-ui.test.mjs`

- [ ] **Step 1:** Write failing tests verifying `/pt-pt/`, `/en/`, `/es/` load `currency-estimate-usd.js` before `store-intl.js`, include exact BR-matching UTMify scripts (`utms/latest.js` + `pixel.js` `6a1f37d4b460776ed0169286`), contain NO CAPI token, include `.tb-price-est` CSS, and `store-intl.js` renders estimate spans cleanly without mutating `USD` prices or checkout links.
- [ ] **Step 2:** Run `node --test tests/intl-currency-ui.test.mjs` — confirm RED.
- [ ] **Step 3:** Update `store-intl.js` and the 3 international HTML files minimally (same-version cache-bust `?v=20261224-geo-fx-v1`).
- [ ] **Step 4:** Run `node --test tests/intl-currency-ui.test.mjs`, full `node --test tests/*.test.mjs`, and verify `git diff b20c460 --stat` only touches allowed files.

### Task 3: Visual Verification & Independent Review

- [ ] **Step 1:** Serve worktree `public/` on `127.0.0.1` temporarily and capture headless Chrome screenshots (desktop + mobile) for `/pt-pt/?tb_preview_country=PT` (`EUR`), `/pt-pt/?tb_preview_country=AO` (`USD` only), `/es/?tb_preview_country=MX` (`MXN`), `/en/?tb_preview_country=GB` (`GBP`), `/en/?tb_preview_country=US` (`USD` only), verifying zero console/page errors and zero overflow.
- [ ] **Step 2:** Dispatch independent `elbs-revisor` with `git diff b20c460` + test evidence. Fix any Crítico/Importante issues if found and re-test.
- [ ] **Step 3:** Commit clean branch `feat/intl-currency-estimate` (no push, no merge, no deploy).
