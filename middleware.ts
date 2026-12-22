import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';

// Per-request nonce CSP. Next.js injects inline flight/hydration scripts, so
// a static `script-src 'self'` renders a blank page; the nonce (plus
// 'strict-dynamic' for chunks those scripts load) is the standard fix.
const isProduction = process.env.NODE_ENV === 'production';

let apiOrigin = '';
try {
  // Mirror the client default (lib/api.ts) outside production, otherwise CSP
  // blocks the API on a fresh clone where the env var is unset. Production
  // builds fail without the origin (see next.config), so '' is safe there.
  const configured =
    process.env.NEXT_PUBLIC_API_BASE_URL || (isProduction ? '' : 'http://localhost:8000');
  apiOrigin = new URL(configured).origin;
} catch {
  apiOrigin = '';
}
const connectSrc = ["'self'", apiOrigin, isProduction ? '' : 'ws://localhost:3000']
  .filter(Boolean)
  .join(' ');

export function middleware(request: NextRequest) {
  const nonce = btoa(crypto.randomUUID());
  const contentSecurityPolicy = [
    "default-src 'self'",
    "base-uri 'self'",
    "frame-ancestors 'none'",
    "form-action 'self'",
    "object-src 'none'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${isProduction ? '' : " 'unsafe-eval'"}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    `connect-src ${connectSrc}`,
    "worker-src 'self' blob:",
  ].join('; ');

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set('x-nonce', nonce);
  requestHeaders.set('Content-Security-Policy', contentSecurityPolicy);

  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set('Content-Security-Policy', contentSecurityPolicy);
  return response;
}

export const config = {
  matcher: [
    '/((?!api|_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|css|js|woff2?)$).*)',
  ],
};
