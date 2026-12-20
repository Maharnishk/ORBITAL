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
const connectSrc = ["'self'", apiOrigin, isProduction ? '' : 'ws://localhost:3000']
  .filter(Boolean)
  .join(' ');

const contentSecurityPolicy = [
  "default-src 'self'",
  "base-uri 'self'",
  "frame-ancestors 'none'",
  "form-action 'self'",
  "object-src 'none'",
  `script-src 'self'${isProduction ? '' : " 'unsafe-eval'"}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  `connect-src ${connectSrc}`,
  "worker-src 'self' blob:",
].join('; ');

const securityHeaders = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
  { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
  { key: 'Content-Security-Policy', value: contentSecurityPolicy },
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
