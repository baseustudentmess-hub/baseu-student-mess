// Shared CORS allowlist and trusted application origin utilities for Edge Functions.
// Never uses wildcard Access-Control-Allow-Origin for authenticated/mutating endpoints,
// and never trusts client-supplied body.appOrigin values for email links.

const DEFAULT_ALLOWED_ORIGINS = [
  'https://baseu-student-mess.vercel.app',
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:4173',
  'http://127.0.0.1:4173',
];

export function parseAllowedOrigins(): string[] {
  const configuredPortalUrl = Deno.env.get('PORTAL_APP_URL')?.trim();
  const extraRaw = Deno.env.get('ALLOWED_CORS_ORIGINS')?.trim() ?? '';

  const candidates = [
    ...DEFAULT_ALLOWED_ORIGINS,
    ...(configuredPortalUrl ? [configuredPortalUrl] : []),
    ...extraRaw.split(',').map((s) => s.trim()).filter(Boolean),
  ];

  const normalized = new Set<string>();
  for (const item of candidates) {
    try {
      const parsed = new URL(item);
      if (parsed.protocol === 'https:' || parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1') {
        normalized.add(parsed.origin);
      }
    } catch {
      // Ignore malformed origin entries
    }
  }
  return Array.from(normalized);
}

export function getCorsHeaders(
  req: Request,
  extraAllowHeaders = ''
): Record<string, string> {
  const allowed = parseAllowedOrigins();
  const requestOrigin = req.headers.get('origin')?.trim() ?? '';
  const allowOrigin =
    requestOrigin && allowed.includes(requestOrigin)
      ? requestOrigin
      : Deno.env.get('PORTAL_APP_URL')?.trim()?.replace(/\/+$/, '') || allowed[0];

  const baseHeaders = 'authorization, x-client-info, apikey, content-type';
  const allowHeaders = extraAllowHeaders
    ? `${baseHeaders}, ${extraAllowHeaders}`
    : baseHeaders;

  return {
    'Access-Control-Allow-Origin': allowOrigin,
    'Access-Control-Allow-Headers': allowHeaders,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    Vary: 'Origin',
  };
}

export function requireTrustedPortalAppUrl(): string {
  const raw = Deno.env.get('PORTAL_APP_URL')?.trim();
  if (!raw) {
    throw new Error(
      'Server configuration error: PORTAL_APP_URL secret must be set in Supabase Edge Function secrets before generating onboarding or verification links.'
    );
  }
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error('Server configuration error: PORTAL_APP_URL is not a valid URL.');
  }
  const isLocal =
    parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
  if (parsed.protocol !== 'https:' && !isLocal) {
    throw new Error(
      'Server configuration error: PORTAL_APP_URL must use https:// in production.'
    );
  }
  return parsed.origin;
}

export function buildValidatedPortalUrl(
  trustedOrigin: string,
  path: string,
  params?: Record<string, string>
): string {
  const target = new URL(path, trustedOrigin);
  if (target.origin !== trustedOrigin) {
    throw new Error('Blocked unsafe redirect URL origin.');
  }
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      target.searchParams.set(k, v);
    }
  }
  return target.toString();
}
