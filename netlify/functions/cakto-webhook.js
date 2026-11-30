import { createClient } from "@supabase/supabase-js"
// Dynamic import mantém o arquivo como CJS (sem "type":"module" no package.json)
// Static ESM import quebraria com ERR_REQUIRE_ESM nas Netlify Lambda Functions

async function getCaktoAccessToken() {
  if (process.env.CAKTO_TOKEN) return process.env.CAKTO_TOKEN
  const clientId = process.env.CAKTO_CLIENT_ID || process.env.CACKTO_CLIENT_ID
  const clientSecret = process.env.CAKTO_CLIENT_SECRET || process.env.CACKTO_CLIENT_SECRET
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

export async function handler(event) {
  if (event?.httpMethod && event.httpMethod !== "POST") {
    return { statusCode: 200, body: "ok" }
  }

  const { processCaktoWebhookEvent } = await import("./lib/cakto-webhook-processor.mjs")

  const saveLegacyLicense = async (record) => {
    if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
      return
    }
    const supabase = createClient(
      process.env.SUPABASE_URL,
      process.env.SUPABASE_SERVICE_ROLE_KEY
    )
    await supabase.from("ir_licenses").insert(record)
  }

  const sendGa4 = async (order) => {
    const { sendGa4Purchase } = await import("./lib/ga4-purchase.mjs")
    return sendGa4Purchase(order)
  }

  return processCaktoWebhookEvent(event, {
    getAccessToken: getCaktoAccessToken,
    saveLegacyLicense,
    sendGa4
  })
}
