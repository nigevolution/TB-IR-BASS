import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"

const ROOT = path.resolve(import.meta.dirname, "..")
const NETLIFY_TOML = path.join(ROOT, "netlify.toml")
const FN_DIR = path.join(ROOT, "netlify", "functions")

test("hardening: netlify.toml defines Content-Security-Policy-Report-Only covering all public origins", () => {
  const content = fs.readFileSync(NETLIFY_TOML, "utf-8")
  const match = content.match(/Content-Security-Policy-Report-Only\s*=\s*"([^"]+)"/)
  assert.ok(match, "netlify.toml must define Content-Security-Policy-Report-Only")
  const csp = match[1]
  for (const required of [
    "default-src 'self'",
    "base-uri 'self'",
    "object-src 'none'",
    "frame-ancestors 'self'",
    "form-action 'self' https://pay.cakto.com.br",
    "https://www.googletagmanager.com",
    "https://connect.facebook.net",
    "https://tb-bass-ir-preview-5sieyq2o4a-uc.a.run.app",
    "https://storage.googleapis.com",
    "https://www.instagram.com",
    "https://tb-bass-license-api-179614473145.southamerica-east1.run.app",
    "https://cdn.jsdelivr.net",
    "https://zyvqkqpdhwukbxmkgawa.supabase.co"
  ]) {
    assert.ok(csp.includes(required), `CSP missing required entry: ${required}`)
  }
})

test("hardening: rate-limit hashes IP, uses make_interval, returns remaining retryAfter, and fails open on DB error", async () => {
  const { extractClientIp, hashRateLimitKey, consumeRateLimit, evaluateCheckoutRateLimit } = await import(
    path.join(FN_DIR, "lib", "rate-limit.mjs")
  )

  const reqNf = new Request("https://tbbassir.com.br/", {
    headers: { "x-nf-client-connection-ip": "203.0.113.10", "x-forwarded-for": "198.51.100.1, 10.0.0.1" }
  })
  assert.equal(extractClientIp(reqNf), "203.0.113.10")

  const reqXff = new Request("https://tbbassir.com.br/", {
    headers: { "x-forwarded-for": "198.51.100.5, 10.0.0.1" }
  })
  assert.equal(extractClientIp(reqXff), "198.51.100.5")

  assert.equal(extractClientIp(new Request("https://tbbassir.com.br/")), "unknown")

  const hashed = hashRateLimitKey("checkout-usd", "203.0.113.10")
  assert.match(hashed, /^[0-9a-f]{64}$/)
  assert.equal(hashed.includes("203.0.113.10"), false)

  const seenSql = []
  const seenParams = []
  let count = 0
  const mockSql = async (strings, ...values) => {
    seenSql.push(strings.join("?"))
    seenParams.push(...values)
    count += 1
    return [{ request_count: count, retry_after_seconds: 123 }]
  }

  for (let i = 1; i <= 2; i += 1) {
    const res = await consumeRateLimit(mockSql, {
      bucket: "checkout-usd",
      ip: "203.0.113.10",
      windowSeconds: 600,
      maxRequests: 2
    })
    assert.equal(res.allowed, true)
    assert.equal(res.count, i)
  }

  const blocked = await consumeRateLimit(mockSql, {
    bucket: "checkout-usd",
    ip: "203.0.113.10",
    windowSeconds: 600,
    maxRequests: 2
  })
  assert.equal(blocked.allowed, false)
  assert.equal(blocked.retryAfterSeconds, 123)
  assert.match(seenSql[0], /make_interval\(secs => \?::int\)/)
  assert.match(seenSql[0], /retry_after_seconds/)
  assert.equal(seenParams.some((v) => String(v).includes("203.0.113.10")), false)

  const failOpen = await evaluateCheckoutRateLimit(
    reqNf,
    async () => { throw new Error("pg transient error") },
    "checkout-usd"
  )
  assert.equal(failOpen.allowed, true)
})

test("hardening: USD and BRL dynamic checkouts return 429 on cache miss over limit and skip RL on cache hit", async () => {
  const { createUsdCartCheckoutHandler } = await import(path.join(FN_DIR, "create-cart-checkout-usd.mjs"))
  const { createCartCheckoutHandler } = await import(path.join(FN_DIR, "create-cart-checkout.mjs"))

  let usdOfferCalls = 0
  let usdRlCalls = 0
  const resUsdHit = await createUsdCartCheckoutHandler(
    new Request("https://tbbassir.com.br/.netlify/functions/create-cart-checkout-usd", {
      method: "POST",
      headers: { "content-type": "application/json", "x-nf-client-connection-ip": "203.0.113.99" },
      body: JSON.stringify({ irIds: ["fender-ultra-2", "sadowsky-metroline"] })
    }),
    {
      getSql: () => ({}),
      ensureSchema: async () => {},
      findCached: async () => ({ checkout_url: "https://pay.cakto.com.br/cached-usd" }),
      checkRateLimit: async () => { usdRlCalls += 1; return { allowed: false, retryAfterSeconds: 600 } },
      createOffer: async () => { usdOfferCalls += 1; return {} }
    }
  )
  assert.equal(resUsdHit.status, 200)
  assert.equal(usdRlCalls, 0)
  assert.equal(usdOfferCalls, 0)

  const resUsdBlocked = await createUsdCartCheckoutHandler(
    new Request("https://tbbassir.com.br/.netlify/functions/create-cart-checkout-usd", {
      method: "POST",
      headers: { "content-type": "application/json", "x-nf-client-connection-ip": "203.0.113.99" },
      body: JSON.stringify({ irIds: ["fender-ultra-2", "sadowsky-metroline"] })
    }),
    {
      getSql: () => ({}),
      ensureSchema: async () => {},
      findCached: async () => null,
      checkRateLimit: async () => ({ allowed: false, count: 16, retryAfterSeconds: 45 }),
      createOffer: async () => { usdOfferCalls += 1; return {} }
    }
  )
  assert.equal(resUsdBlocked.status, 429)
  assert.equal(resUsdBlocked.headers.get("retry-after"), "45")
  assert.equal(usdOfferCalls, 0)

  let brlRlCalls = 0
  let brlOfferCalls = 0
  const resBrlHit = await createCartCheckoutHandler(
    new Request("https://tbbassir.com.br/.netlify/functions/create-cart-checkout", {
      method: "POST",
      headers: { "content-type": "application/json", "x-nf-client-connection-ip": "203.0.113.88" },
      body: JSON.stringify({ irIds: ["fender-ultra-2", "sadowsky-metroline"] })
    }),
    {
      getSql: () => ({}),
      ensureSchema: async () => {},
      findCached: async () => ({ checkout_url: "https://pay.cakto.com.br/cached-brl" }),
      checkRateLimit: async () => { brlRlCalls += 1; return { allowed: false, retryAfterSeconds: 600 } },
      createOffer: async () => { brlOfferCalls += 1; return {} }
    }
  )
  assert.equal(resBrlHit.status, 200)
  assert.equal(brlRlCalls, 0)
  assert.equal(brlOfferCalls, 0)

  const resBrlBlocked = await createCartCheckoutHandler(
    new Request("https://tbbassir.com.br/.netlify/functions/create-cart-checkout", {
      method: "POST",
      headers: { "content-type": "application/json", "x-nf-client-connection-ip": "203.0.113.88" },
      body: JSON.stringify({ irIds: ["fender-ultra-2", "sadowsky-metroline"] })
    }),
    {
      getSql: () => ({}),
      ensureSchema: async () => {},
      findCached: async () => null,
      checkRateLimit: async () => ({ allowed: false, count: 16, retryAfterSeconds: 320 }),
      createOffer: async () => { brlOfferCalls += 1; return {} }
    }
  )
  assert.equal(resBrlBlocked.status, 429)
  assert.equal(resBrlBlocked.headers.get("retry-after"), "320")
  assert.equal(brlOfferCalls, 0)
})

function makePromiseLike(executor) {
  return {
    then(onFulfilled, onRejected) {
      return Promise.resolve().then(executor).then(onFulfilled, onRejected)
    }
  }
}

test("hardening: vault.mjs uses factory DI, atomic claim, and PromiseLike-safe rollback (no .catch)", async () => {
  const { createVaultHandler } = await import(path.join(FN_DIR, "vault.mjs"))

  let dbCalls = 0
  const badHandler = createVaultHandler({ createClient: () => { dbCalls += 1; return {} } })
  const badRes = await badHandler({ queryStringParameters: { token: "../evil" } })
  assert.equal(badRes.statusCode, 403)
  assert.equal(dbCalls, 0)

  const makeSupabase = ({ claimData, listData, downloadErr = null, listThrows = false, rollbackErr = null, ops = [] }) => ({
    from: () => ({
      update: (patch) => {
        ops.push({ op: "update", patch })
        const chain = {
          eq: (col, val) => { ops.push({ op: "eq", col, val }); return chain },
          gt: (col) => { ops.push({ op: "gt", col }); return chain },
          select: () => ({ single: async () => ({ data: claimData, error: claimData ? null : { message: "not found" } }) }),
          // Faithful PostgrestFilterBuilder: PromiseLike WITHOUT .catch()
          then: makePromiseLike(() => ({ error: patch.used === false ? rollbackErr : null })).then
        }
        return chain
      }
    }),
    storage: {
      from: () => ({
        list: async () => {
          ops.push({ op: "storage_list" })
          if (listThrows) throw new Error("storage boom")
          return { data: listData, error: null }
        },
        download: async () => {
          ops.push({ op: "storage_download" })
          return downloadErr
            ? { data: null, error: downloadErr }
            : { data: new Blob(["wav-bytes"]), error: null }
        }
      })
    }
  })

  const expiredRes = await createVaultHandler({
    createClient: () => makeSupabase({ claimData: null, listData: [] })
  })({ queryStringParameters: { token: "expired_token_12345" } })
  assert.equal(expiredRes.statusCode, 403)

  const okOps = []
  const okRes = await createVaultHandler({
    createClient: () => makeSupabase({
      claimData: { token: "valid_token_123456", ir_file: "test.wav" },
      listData: [{ id: "1", name: "test.wav" }],
      ops: okOps
    })
  })({ queryStringParameters: { token: "valid_token_123456" } })
  assert.equal(okRes.statusCode, 200)
  assert.equal(okRes.headers["X-Content-Type-Options"], "nosniff")
  assert.ok(okOps.findIndex((o) => o.op === "update" && o.patch.used === true) < okOps.findIndex((o) => o.op === "storage_download"))

  const missOps = []
  const missRes = await createVaultHandler({
    createClient: () => makeSupabase({
      claimData: { token: "valid_token_999999", ir_file: "missing.wav" },
      listData: [],
      ops: missOps
    })
  })({ queryStringParameters: { token: "valid_token_999999" } })
  assert.equal(missRes.statusCode, 404)
  assert.ok(missOps.some((o) => o.op === "update" && o.patch.used === false))

  const emptyFileOps = []
  const emptyFileRes = await createVaultHandler({
    createClient: () => makeSupabase({
      claimData: { token: "valid_token_empty1", ir_file: "" },
      listData: [],
      ops: emptyFileOps
    })
  })({ queryStringParameters: { token: "valid_token_empty1" } })
  assert.equal(emptyFileRes.statusCode, 404)
  assert.ok(emptyFileOps.some((o) => o.op === "update" && o.patch.used === false))

  const dlFailOps = []
  const dlFailRes = await createVaultHandler({
    createClient: () => makeSupabase({
      claimData: { token: "valid_token_dlfail", ir_file: "test.wav" },
      listData: [{ id: "1", name: "test.wav" }],
      downloadErr: { message: "boom" },
      ops: dlFailOps
    })
  })({ queryStringParameters: { token: "valid_token_dlfail" } })
  assert.equal(dlFailRes.statusCode, 404)
  assert.ok(dlFailOps.some((o) => o.op === "update" && o.patch.used === false))

  const throwOps = []
  const throwRes = await createVaultHandler({
    createClient: () => makeSupabase({
      claimData: { token: "valid_token_throw1", ir_file: "test.wav" },
      listData: [],
      listThrows: true,
      rollbackErr: { message: "db error on rollback" },
      ops: throwOps
    })
  })({ queryStringParameters: { token: "valid_token_throw1" } })
  assert.equal(throwRes.statusCode, 500)
  assert.ok(throwOps.some((o) => o.op === "update" && o.patch.used === false), "catch block must rollback without calling .catch()")
})

test("hardening: l.mjs uses factory DI, validates token format, sets no-store + encoded redirect", async () => {
  const { createShortLinkHandler } = await import(path.join(FN_DIR, "l.mjs"))

  let dbCalls = 0
  const badRes = await createShortLinkHandler({
    createClient: () => { dbCalls += 1; return {} }
  })({ path: "/L/bad" })
  assert.equal(badRes.statusCode, 403)
  assert.equal(dbCalls, 0)

  const okRes = await createShortLinkHandler({
    createClient: () => ({
      from: () => ({
        select: () => ({
          eq: () => ({
            single: async () => ({
              data: { used: false, expires_at: new Date(Date.now() + 60_000).toISOString() },
              error: null
            })
          })
        })
      })
    })
  })({ path: "/L/abcDEF_123456" })
  assert.equal(okRes.statusCode, 302)
  assert.equal(okRes.headers["Cache-Control"], "no-store, no-cache")
  assert.equal(okRes.headers.Location, "/.netlify/functions/vault?token=abcDEF_123456")
})

test("hardening: mp_webhook.js handles HEAD, methods, base64, paymentId validation, 502, insert error, and success", async () => {
  const { createMpWebhookHandler } = await import(path.join(FN_DIR, "mp_webhook.js"))

  assert.equal((await createMpWebhookHandler()({ httpMethod: "GET" })).statusCode, 200)
  assert.equal((await createMpWebhookHandler()({ httpMethod: "HEAD" })).statusCode, 200)
  assert.equal((await createMpWebhookHandler()({ httpMethod: "DELETE" })).statusCode, 405)
  assert.equal((await createMpWebhookHandler()({ httpMethod: "POST", body: "{not-json" })).statusCode, 400)
  assert.equal((await createMpWebhookHandler()({ httpMethod: "POST", body: JSON.stringify({}) })).statusCode, 200)

  let fetchCalled = false
  const badId = await createMpWebhookHandler({
    fetchFn: async () => { fetchCalled = true; return new Response("{}") }
  })({ httpMethod: "POST", body: JSON.stringify({ data: { id: "../../users/me" } }) })
  assert.equal(badId.statusCode, 400)
  assert.equal(fetchCalled, false)

  const mp502 = await createMpWebhookHandler({
    fetchFn: async () => new Response("error", { status: 503 })
  })({
    httpMethod: "POST",
    isBase64Encoded: true,
    body: Buffer.from(JSON.stringify({ data: { id: "12345" } })).toString("base64")
  })
  assert.equal(mp502.statusCode, 502)

  const insertErrRes = await createMpWebhookHandler({
    fetchFn: async () => new Response(JSON.stringify({ status: "approved", payer: { email: "buyer@example.com" } }), { status: 200 }),
    createClient: () => ({ from: () => ({ insert: async () => ({ error: { message: "db down" } }) }) })
  })({ httpMethod: "POST", body: JSON.stringify({ data: { id: "12345" } }) })
  assert.equal(insertErrRes.statusCode, 500)

  const inserted = []
  const okRes = await createMpWebhookHandler({
    fetchFn: async () => new Response(JSON.stringify({
      status: "approved",
      payer: { email: "buyer@example.com" },
      additional_info: { items: [{ title: "Fender IR" }] }
    }), { status: 200 }),
    createClient: () => ({ from: () => ({ insert: async (row) => { inserted.push(row); return { error: null } } }) })
  })({ httpMethod: "POST", body: JSON.stringify({ data: { id: "12345" } }) })
  assert.equal(okRes.statusCode, 200)
  assert.equal(inserted.length, 1)
  assert.equal(inserted[0].used, false)
})
