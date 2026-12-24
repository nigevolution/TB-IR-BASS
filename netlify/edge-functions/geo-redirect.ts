const SPANISH_COUNTRIES = new Set([
  "AR", "BO", "CL", "CO", "CR", "CU", "DO", "EC", "ES", "GQ",
  "GT", "HN", "MX", "NI", "PA", "PE", "PR", "PY", "SV", "UY", "VE",
]);

// Lusophone countries outside Brazil receive European Portuguese copy with USD checkout (never BRL/R$).
const PORTUGUESE_INTL_COUNTRIES = new Set([
  "PT", "AO", "MZ", "CV", "GW", "ST", "TL",
]);

const STATIC_EXT_RE =
  /\.(?:css|js|mjs|map|json|xml|txt|png|jpe?g|webp|gif|svg|ico|woff2?|ttf|mp4|webm|mp3|wav|vtt|pdf)$/i;

const BYPASS_PREFIXES = [
  "/en/",
  "/es/",
  "/pt-pt/",
  "/L/",
  "/l/",
  "/obrigado/",
  "/politica-de-devolucao/",
  "/politica-de-privacidade/",
  "/termos-de-uso/",
  "/avaliar/",
  "/vault/",
  "/api/",
  "/.netlify/",
  "/assets/",
  "/audio/",
  "/videos/",
  "/videos-ir-para-baixo/",
  "/js/",
  "/css/",
];

const REDIRECT_PATHS = [
  "/",
  "/index.html",
  "/trackpilot",
  "/trackpilot/",
];

const REDIRECT_PREFIXES = [
  "/ir/",
  "/ir-para-baixo/",
  "/como-instalar-ir-na-tank-b/",
];

function readLangCookie(cookieHeader: string | null): "en" | "es" | "pt-pt" | null {
  if (!cookieHeader) return null;
  const parts = cookieHeader.split(";");
  for (const part of parts) {
    const [rawKey, rawVal] = part.trim().split("=");
    if (rawKey === "tb_lang") {
      // Only international USD locales are selectable via cookie; pt/BRL cannot be forced by non-BR visitors.
      if (rawVal === "en" || rawVal === "es" || rawVal === "pt-pt") return rawVal;
      return null;
    }
  }
  return null;
}

function shouldCheckRedirect(pathname: string): boolean {
  if (pathname === "/en" || pathname === "/es" || pathname === "/pt-pt") return false;
  if (STATIC_EXT_RE.test(pathname) && pathname !== "/index.html") return false;
  if (BYPASS_PREFIXES.some((prefix) => pathname.startsWith(prefix))) return false;
  if (REDIRECT_PATHS.includes(pathname)) return true;
  if (REDIRECT_PREFIXES.some((prefix) => pathname.startsWith(prefix))) return true;
  return false;
}

export function resolveIntlRedirect(
  requestUrl: string,
  countryCode: string | undefined | null,
  cookieHeader: string | null
): string | null {
  const url = new URL(requestUrl);
  const { pathname, search } = url;

  if (pathname === "/en") return `${url.origin}/en/${search}`;
  if (pathname === "/es") return `${url.origin}/es/${search}`;
  if (pathname === "/pt-pt") return `${url.origin}/pt-pt/${search}`;

  if (!shouldCheckRedirect(pathname)) return null;

  const normalizedCountry = (countryCode || "").trim().toUpperCase();
  // Local dev / missing geo header: fall through without breaking local preview of "/".
  if (!normalizedCountry) return null;
  // Brazil always receives the native Portuguese / BRL storefront.
  if (normalizedCountry === "BR") return null;

  const cookieLocale = readLangCookie(cookieHeader);
  const targetLocale: "en" | "es" | "pt-pt" =
    cookieLocale ??
    (PORTUGUESE_INTL_COUNTRIES.has(normalizedCountry)
      ? "pt-pt"
      : SPANISH_COUNTRIES.has(normalizedCountry)
        ? "es"
        : "en");

  return `${url.origin}/${targetLocale}/${search}`;
}

export default async function handler(
  request: Request,
  context: { geo?: { country?: { code?: string } }; next: () => Promise<Response> }
): Promise<Response> {
  const target = resolveIntlRedirect(
    request.url,
    context?.geo?.country?.code,
    request.headers.get("cookie")
  );

  if (target) {
    return new Response(null, {
      status: 302,
      headers: {
        Location: target,
        "Cache-Control": "private, no-store, max-age=0",
        Vary: "Cookie",
      },
    });
  }

  return context.next();
}
