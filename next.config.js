/** @type {import('next').NextConfig} */
const path = require('path');

const isProduction = process.env.NODE_ENV === 'production';

// The browser API origin is baked in at build time via NEXT_PUBLIC_*.
let apiOrigin = '';
try {
  apiOrigin = new URL(process.env.NEXT_PUBLIC_API_BASE_URL || '').origin;
} catch {
  apiOrigin = '';
}
if (isProduction && !apiOrigin && process.argv.includes('build')) {
  // Without this the browser bundle silently falls back to localhost:8000.
  throw new Error(
    'NEXT_PUBLIC_API_BASE_URL must be set to a valid absolute API origin for production builds'
  );
}
// CSP is set per-request with a nonce in middleware.ts; a static CSP header
// here would be enforced alongside it and block Next's inline scripts.
const securityHeaders = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
  { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
  { key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' },
];

const nextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  outputFileTracingRoot: path.join(__dirname),
  transpilePackages: ['three'],
  async headers() {
    return [{ source: '/:path*', headers: securityHeaders }];
  },
};

module.exports = nextConfig;
