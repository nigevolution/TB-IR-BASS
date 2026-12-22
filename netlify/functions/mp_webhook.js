import crypto from "node:crypto"
import { createClient as defaultCreateClient } from "@supabase/supabase-js"

const PAYMENT_ID_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/

function decodeBody(event) {
  if (event?.body == null) return "{}"
  if (typeof event.body !== "string") return JSON.stringify(event.body)
  if (event.isBase64Encoded) return Buffer.from(event.body, "base64").toString("utf8")
  return event.body
}

export function createMpWebhookHandler(deps = {}) {
  const fetchFn = deps.fetchFn || fetch
  const createClient = deps.createClient || defaultCreateClient

  return async (event) => {
    const method = String(event?.httpMethod || "GET").toUpperCase()
    if (method === "GET" || method === "HEAD") {
      return { statusCode: 200, body: "ok" }
    }
    if (method !== "POST") {
      return { statusCode: 405, body: "method_not_allowed" }
    }

    let payload
    try {
      payload = JSON.parse(decodeBody(event) || "{}")
    } catch {
      return { statusCode: 400, body: "invalid_json" }
    }

    const rawPaymentId = payload?.data?.id
    if (rawPaymentId === undefined || rawPaymentId === null || rawPaymentId === "") {
      return { statusCode: 200, body: "ignored" }
    }
    const paymentId = String(rawPaymentId).trim()
    if (!PAYMENT_ID_PATTERN.test(paymentId)) {
      return { statusCode: 400, body: "invalid_payment_id" }
    }

    try {
      const mpRes = await fetchFn(
        `https://api.mercadopago.com/v1/payments/${encodeURIComponent(paymentId)}`,
        { headers: { Authorization: `Bearer ${process.env.MP_ACCESS_TOKEN}` } }
      )
      if (!mpRes.ok) {
        return { statusCode: 502, body: "mp_lookup_failed" }
      }
      const mp = await mpRes.json()
      if (mp?.status !== "approved") {
        return { statusCode: 200, body: "pending" }
      }

      const supabase = createClient(
        process.env.SUPABASE_URL,
        process.env.SUPABASE_SERVICE_ROLE_KEY
      )

      const email = String(mp.payer?.email || "cliente@tbirbass.com").trim().toLowerCase()
      const product = String(mp.additional_info?.items?.[0]?.title || "IR").trim().slice(0, 200)
      const token = crypto.randomUUID()

      const { error: insertErr } = await supabase.from("ir_licenses").insert({
        email,
        product,
        token,
        used: false,
        expires_at: new Date(Date.now() + 1000 * 60 * 30).toISOString()
      })
      if (insertErr) {
        console.error("[mp_webhook] insert error:", insertErr.message || insertErr)
        return { statusCode: 500, body: "license_insert_failed" }
      }

      return { statusCode: 200, body: "ok" }
    } catch (err) {
      console.error("[mp_webhook]", err?.message || err)
      return { statusCode: 500, body: "internal_error" }
    }
  }
}

export async function handler(event, _context) {
  return createMpWebhookHandler()(event)
}
