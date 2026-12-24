const ISO_COUNTRY_RE = /^[A-Z]{2}$/;

export function resolveGeoCountry(countryCode: string | undefined | null): string | null {
  if (typeof countryCode !== "string") return null;
  const normalized = countryCode.trim().toUpperCase();
  return ISO_COUNTRY_RE.test(normalized) ? normalized : null;
}

export default async function handler(
  _request: Request,
  context: { geo?: { country?: { code?: string } } }
): Promise<Response> {
  const country = resolveGeoCountry(context?.geo?.country?.code);
  return new Response(JSON.stringify({ country }), {
    status: 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "private, no-store, max-age=0",
    },
  });
}
