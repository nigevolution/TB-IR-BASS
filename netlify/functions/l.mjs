import { createClient as defaultCreateClient } from "@supabase/supabase-js"

const TOKEN_PATTERN = /^[a-zA-Z0-9_-]{8,128}$/

export function createShortLinkHandler(deps = {}) {
  const createClient = deps.createClient || defaultCreateClient

  return async (event) => {
    const code = String(event?.path || "").split("/").filter(Boolean).pop() || ""
    if (!TOKEN_PATTERN.test(code)) {
      return { statusCode: 403, body: "Link expirado" }
    }

    try {
      const supabase = createClient(
        process.env.SUPABASE_URL,
        process.env.SUPABASE_SERVICE_ROLE_KEY
      )

      const { data, error } = await supabase
        .from("ir_licenses")
        .select("used, expires_at")
        .eq("token", code)
        .single()

      if (error || !data || data.used || new Date(data.expires_at) < new Date()) {
        return { statusCode: 403, body: "Link expirado" }
      }

      return {
        statusCode: 302,
        headers: {
          Location: `/.netlify/functions/vault?token=${encodeURIComponent(code)}`,
          "Cache-Control": "no-store, no-cache"
        }
      }
    } catch (err) {
      console.error("[l]", err?.message || err)
      return { statusCode: 500, body: "Erro interno" }
    }
  }
}

export const handler = (event, _context) => createShortLinkHandler()(event)
