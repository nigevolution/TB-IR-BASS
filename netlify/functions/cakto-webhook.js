import { markDeliveryWake } from './lib/delivery-wake-gate.mjs'
import { processCaktoWebhookEvent } from "./lib/cakto-webhook-processor.mjs"
import { getBrlCaktoAccessToken } from "./lib/brl-cakto-client.mjs"
import { createDefaultBrlLegacyLicenseWriter } from "./lib/brl-side-effects.mjs"
// Mantém dynamic import de ga4-purchase.mjs para compatibilidade com a suíte full-ads-ga4-tracking
// OAuth BRL unificado via brl-cakto-client.mjs: CAKTO_TOKEN -> CAKTO_CLIENT_ID/CACKTO_CLIENT_ID + CAKTO_CLIENT_SECRET/CACKTO_CLIENT_SECRET em https://api.cakto.com.br/public_api/token/

function isJsonBody(raw) {
  if (typeof raw !== "string") return false
  const trimmed = raw.trim()
  return trimmed.startsWith("{") || trimmed.startsWith("[")
}

export async function handleCaktoWebhookRequest(req, deps = {}) {
  const method = String(req?.method || "POST").toUpperCase()
  const baseHeaders = {
    "x-fn-runtime": "v2",
    "x-fn-rev": "v3-brl-durable"
  }
  if (method !== "POST") {
    return new Response("ok", {
      status: 200,
      headers: { ...baseHeaders, "content-type": "text/plain; charset=utf-8" }
    })
  }

  const body = typeof req?.text === "function" ? await req.text() : ""
  const headers = req?.headers && typeof req.headers.entries === "function"
    ? Object.fromEntries(req.headers.entries())
    : (req?.headers || {})

  const saveLegacyLicense = deps.saveLegacyLicense !== undefined
    ? deps.saveLegacyLicense
    : createDefaultBrlLegacyLicenseWriter()

  const sendGa4 = deps.sendGa4 !== undefined
    ? deps.sendGa4
    : async (order, opts) => {
        const { sendGa4Purchase } = await import("./lib/ga4-purchase.mjs")
        return sendGa4Purchase(order, opts)
      }

  const markWake = deps.markWake !== undefined
    ? deps.markWake
    : (opts) => markDeliveryWake('brl', opts)

  const result = await processCaktoWebhookEvent(
    {
      httpMethod: method,
      headers,
      body,
      isBase64Encoded: false
    },
    {
      getAccessToken: (timeoutMs = 3500) => getBrlCaktoAccessToken(fetch, { timeoutMs }),
      ...deps,
      markWake,
      saveLegacyLicense,
      sendGa4
    }
  )

  const responseBody = result?.body ?? "ok"
  const contentType = isJsonBody(responseBody)
    ? "application/json; charset=utf-8"
    : "text/plain; charset=utf-8"

  return new Response(responseBody, {
    status: result?.statusCode || 200,
    headers: { ...baseHeaders, "content-type": contentType }
  })
}

export default async function caktoWebhook(req) {
  return handleCaktoWebhookRequest(req)
}
