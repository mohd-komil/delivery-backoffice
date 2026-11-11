import type { NextConfig } from 'next';

const basePath = process.env.VERCEL === '1' ? '/crew' : '';
const privateHeaders = [{ key: 'Cache-Control', value: 'private, no-store' }];

const config: NextConfig = {
  basePath,
  env: { NEXT_PUBLIC_CREW_BASE_PATH: basePath },
  poweredByHeader: false,
  reactStrictMode: true,
  headers() {
    return Promise.resolve([
      {
        source: '/:path*',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Referrer-Policy', value: 'no-referrer' },
        ],
      },
      { source: '/visits/:path*', headers: privateHeaders },
      { source: '/routes/:path*', headers: privateHeaders },
      {
        source: '/sw.js',
        headers: [
          { key: 'Cache-Control', value: 'no-cache, no-store, must-revalidate' },
          { key: 'Content-Security-Policy', value: "default-src 'self'; script-src 'self'" },
        ],
      },
    ]);
  },
};

export default config;
