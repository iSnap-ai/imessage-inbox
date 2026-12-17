import type { NextConfig } from 'next';

/**
 * Site headers (spec §8). The CSP allows nothing from another origin: no
 * analytics, fonts, images or scripts from third parties. Next needs inline
 * scripts for hydration, so script-src keeps 'unsafe-inline' (a nonce-based
 * CSP is a fork task: it makes every page dynamic).
 */
const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${process.env.NODE_ENV === 'development' ? " 'unsafe-eval'" : ''}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' blob: data:",
  "media-src 'self' blob:",
  "connect-src 'self'",
  "font-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

const nextConfig: NextConfig = {
  output: 'standalone',
  poweredByHeader: false,
  reactStrictMode: true,
  devIndicators: false,
  // Native module and server-only SDK: never bundled, loaded by Node at run time.
  serverExternalPackages: ['better-sqlite3', '@isnap/sdk'],
  // The schema and the demo data are read from disk at start; keep them in the standalone output.
  outputFileTracingIncludes: { '/**': ['./kit/schema.sql', './kit/demo/**'] },
  async headers() {
    return [
      {
        // Every route except /api/files, which sets its own sandbox CSP.
        source: '/((?!api/files/).*)',
        headers: [
          { key: 'Content-Security-Policy', value: csp },
          { key: 'Referrer-Policy', value: 'no-referrer' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'X-Frame-Options', value: 'DENY' },
        ],
      },
    ];
  },
};

export default nextConfig;
