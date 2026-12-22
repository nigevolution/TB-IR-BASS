import { createClient as defaultCreateClient } from "@supabase/supabase-js"

const TOKEN_PATTERN = /^[a-zA-Z0-9_-]{8,128}$/

async function rollbackClaim(supabase, token) {
  if (!supabase || !token) return
  try {
    const { error } = await supabase
      .from("ir_licenses")
      .update({ used: false })
      .eq("token", token)
    if (error) {
      console.error("[vault] rollback error:", error.message || error)
    }
  } catch (rbErr) {
    console.error("[vault] rollback failed:", rbErr?.message || rbErr)
  }
}

export function createVaultHandler(deps = {}) {
  const createClient = deps.createClient || defaultCreateClient

  return async (event) => {
    const token = String(event?.queryStringParameters?.token || "").trim()
    if (!TOKEN_PATTERN.test(token)) {
      return { statusCode: 403, body: "Token inválido" }
    }

    let supabase
    let claimedToken = false

    try {
      supabase = createClient(
        process.env.SUPABASE_URL,
        process.env.SUPABASE_SERVICE_ROLE_KEY
      )

      const { data: lic, error: claimErr } = await supabase
        .from("ir_licenses")
        .update({ used: true })
        .eq("token", token)
        .eq("used", false)
        .gt("expires_at", new Date().toISOString())
        .select("*")
        .single()

      if (claimErr || !lic) {
        return { statusCode: 403, body: "Link expirado" }
      }
      claimedToken = true

      const targetFile = String(lic.ir_file || "").toLowerCase()
      if (!targetFile) {
        await rollbackClaim(supabase, token)
        return { statusCode: 404, body: "IR não encontrado no cofre" }
      }

      async function findFileRecursive(dir = "") {
        const { data: list, error: listErr } = await supabase.storage.from("vault").list(dir)
        if (listErr || !Array.isArray(list)) return null
        for (const f of list) {
          if (f.id === null) {
            const found = await findFileRecursive(dir + f.name + "/")
            if (found) return found
          } else if (f.name.toLowerCase() === targetFile) {
            return dir + f.name
          }
        }
        return null
      }

      const foundPath = await findFileRecursive("")
      if (!foundPath) {
        await rollbackClaim(supabase, token)
        return { statusCode: 404, body: "IR não encontrado no cofre" }
      }

      const { data, error } = await supabase.storage.from("vault").download(foundPath)
      if (error || !data) {
        await rollbackClaim(supabase, token)
        return { statusCode: 404, body: "IR não encontrado no cofre" }
      }

      const buffer = Buffer.from(await data.arrayBuffer())
      return {
        statusCode: 200,
        headers: {
          "Content-Type": "audio/wav",
          "Content-Disposition": "inline; filename=ir.wav",
          "X-Content-Type-Options": "nosniff",
          "Cache-Control": "no-store, no-cache",
          "Pragma": "no-cache",
          "Expires": "0"
        },
        body: buffer.toString("base64"),
        isBase64Encoded: true
      }
    } catch (err) {
      if (claimedToken && supabase) {
        await rollbackClaim(supabase, token)
      }
      console.error("[vault]", err?.message || err)
      return { statusCode: 500, body: "Erro interno" }
    }
  }
}

export const handler = (event, _context) => createVaultHandler()(event)
