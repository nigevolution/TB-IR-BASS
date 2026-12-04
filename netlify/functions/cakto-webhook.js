import { createClient } from "@supabase/supabase-js"
import { getEnv } from "./lib/db.mjs"
import { processCaktoWebhookEvent } from "./lib/cakto-webhook-processor.mjs"
// Mantém dynamic import de ga4-purchase.mjs para compatibilidade com a suíte full-ads-ga4-tracking

async function getCaktoAccessToken() {
  const staticToken = getEnv("CAKTO_TOKEN")
  if (staticToken) return staticToken
  const clientId = getEnv("CAKTO_CLIENT_ID") || getEnv("CACKTO_CLIENT_ID")
  const clientSecret = getEnv("CAKTO_CLIENT_SECRET") || getEnv("CACKTO_CLIENT_SECRET")
  if (!clientId || !clientSecret) throw new Error("Cakto credentials not configured")

  const params = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret
  })
  const response = await fetch("https://api.cakto.com.br/public_api/token/", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: params.toString()
  })
  if (!response.ok) throw new Error(`Cakto OAuth failed: ${response.status}`)
  const data = await response.json()
  const token = data.access_token || data.accessToken || data.token
  if (!token) throw new Error("Cakto OAuth returned no access token")
  return token
}

export default async function caktoWebhook(req) {
  const method = String(req?.method || "POST").toUpperCase()
  const responseHeaders = {
    "content-type": "text/plain; charset=utf-8",
    "x-fn-runtime": "v2",
    "x-fn-rev": "v2-direct-import-parallel"
  }
  if (method !== "POST") {
    return new Response("ok", { status: 200, headers: responseHeaders })
  }

  const body = typeof req?.text === "function" ? await req.text() : ""
  const headers = req?.headers && typeof req.headers.entries === "function"
    ? Object.fromEntries(req.headers.entries())
    : (req?.headers || {})

  const saveLegacyLicense = async (record) => {
    const supabaseUrl = getEnv("SUPABASE_URL")
    const supabaseKey = getEnv("SUPABASE_SERVICE_ROLE_KEY")
    if (!supabaseUrl || !supabaseKey) {
      return
    }
    const supabase = createClient(supabaseUrl, supabaseKey)
    await supabase.from("ir_licenses").insert(record)
  }

  const sendGa4 = async (order) => {
    const { sendGa4Purchase } = await import("./lib/ga4-purchase.mjs")
    return sendGa4Purchase(order)
  }

  const result = await processCaktoWebhookEvent(
    {
      httpMethod: method,
      headers,
      body,
      isBase64Encoded: false
    },
    {
      getAccessToken: getCaktoAccessToken,
      saveLegacyLicense,
      sendGa4
    }
  )

  return new Response(result?.body ?? "ok", {
    status: result?.statusCode || 200,
    headers: responseHeaders
  })
}
