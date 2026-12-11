import { handleVerifyBuyerRequest } from './lib/buyer-verification.mjs';

export default async function verifyBuyer(req) {
  const method = String(req?.method || 'POST').toUpperCase();
  if (method !== 'POST') {
    return new Response(JSON.stringify({ error: 'method_not_allowed' }), {
      status: 405,
      headers: { 'Content-Type': 'application/json; charset=utf-8' }
    });
  }

  const body = typeof req?.text === 'function' ? await req.text() : '';
  const headers = req?.headers && typeof req.headers.entries === 'function'
    ? Object.fromEntries(req.headers.entries())
    : (req?.headers || {});

  const result = await handleVerifyBuyerRequest({
    httpMethod: method,
    headers,
    body
  });

  return new Response(result.body, {
    status: result.statusCode || 200,
    headers: result.headers || { 'Content-Type': 'application/json; charset=utf-8' }
  });
}
