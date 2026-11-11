import type { NextConfig } from 'next';

const cloud = process.env.VERCEL === '1';

const config: NextConfig = {
  ...(cloud && { env: { NEXT_PUBLIC_API_URL: '/api' } }),
  poweredByHeader: false,
  reactStrictMode: true,
};

export default config;
