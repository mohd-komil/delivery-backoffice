import 'dotenv/config';
import { z } from 'zod';

const LocalFrontendOrigin = z.enum(['http://127.0.0.1:3000', 'http://localhost:3000', 'http://127.0.0.1:3010', 'http://localhost:3010']);
const LocalCrewOrigin = z.enum([
  'http://127.0.0.1:3002', 'http://localhost:3002',
  'https://127.0.0.1:3002', 'https://localhost:3002',
  'http://127.0.0.1:3012', 'http://localhost:3012',
]);

function isVercelOrigin(origin: string) {
  return /^https:\/\/[a-z0-9][a-z0-9-]*\.vercel\.app$/.test(origin);
}

function isDirectNeonUrl(url: URL, pathname: string) {
  const host = /^ep-[a-z0-9-]+(?:\.[a-z0-9-]+)+\.neon\.tech$/.test(url.hostname);
  const endpoint = url.hostname.split('.')[0];
  const ssl = url.searchParams.getAll('sslmode');
  const channelBinding = url.searchParams.getAll('channel_binding');
  return url.protocol === 'postgresql:' && host && !endpoint?.endsWith('-pooler')
    && (url.port === '' || url.port === '5432') && url.pathname === pathname
    && url.username !== '' && url.password !== '' && url.hash === ''
    && ssl.length === 1 && ssl[0] === 'verify-full'
    && (channelBinding.length === 0 || (channelBinding.length === 1 && channelBinding[0] === 'require'))
    && [...url.searchParams.keys()].every((key) => key === 'sslmode' || key === 'channel_binding');
}

const Environment = z.object({
  BACKOFFICE_RUNTIME: z.enum(['host', 'docker', 'vercel']).default('host'),
  BACKOFFICE_TEST: z.enum(['0', '1']).default('0'),
  DATABASE_URL: z.string().url(),
  TEST_DATABASE_URL: z.string().url().optional(),
  ODOO_DATABASE_URL: z.string().url(),
  PORT: z.coerce.number().int().min(1024).max(65535).default(3001),
  ROUTE_PUBLICATION_ENABLED: z.enum(['false', 'true']).default('false').transform((value) => value === 'true'),
  FRONTEND_ORIGIN: z.string().default('http://127.0.0.1:3000'),
  CREW_FRONTEND_ORIGIN: z.string().optional(),
}).superRefine((environment, context) => {
  if (environment.BACKOFFICE_RUNTIME === 'vercel') {
    if (!isVercelOrigin(environment.FRONTEND_ORIGIN)) {
      context.addIssue({ code: 'custom', path: ['FRONTEND_ORIGIN'], message: 'Use the exact HTTPS origin of the Vercel project' });
    }
    if (environment.CREW_FRONTEND_ORIGIN !== undefined && environment.CREW_FRONTEND_ORIGIN !== environment.FRONTEND_ORIGIN) {
      context.addIssue({ code: 'custom', path: ['CREW_FRONTEND_ORIGIN'], message: 'Both interfaces use the same Vercel origin' });
    }
    if (environment.BACKOFFICE_TEST !== '0' || environment.TEST_DATABASE_URL !== undefined) {
      context.addIssue({ code: 'custom', path: ['BACKOFFICE_TEST'], message: 'Vercel runtime cannot use an isolated local test database' });
    }
  } else {
    if (!LocalFrontendOrigin.safeParse(environment.FRONTEND_ORIGIN).success) {
      context.addIssue({ code: 'custom', path: ['FRONTEND_ORIGIN'], message: 'Use an approved local Backoffice origin' });
    }
    if (environment.CREW_FRONTEND_ORIGIN !== undefined && !LocalCrewOrigin.safeParse(environment.CREW_FRONTEND_ORIGIN).success) {
      context.addIssue({ code: 'custom', path: ['CREW_FRONTEND_ORIGIN'], message: 'Use an approved local Crew origin' });
    }
  }
  if (environment.FRONTEND_ORIGIN.endsWith(':3010') && environment.BACKOFFICE_TEST !== '1') {
    context.addIssue({ code: 'custom', path: ['FRONTEND_ORIGIN'], message: 'The publication browser-demo origin requires the isolated test runtime' });
  }
  if (environment.CREW_FRONTEND_ORIGIN?.endsWith(':3012') && environment.BACKOFFICE_TEST !== '1') {
    context.addIssue({ code: 'custom', path: ['CREW_FRONTEND_ORIGIN'], message: 'The route Crew browser-demo origin requires the isolated test runtime' });
  }
  const targets = [
    ['DATABASE_URL', environment.DATABASE_URL, '/delivery_backoffice'],
    ['TEST_DATABASE_URL', environment.TEST_DATABASE_URL, '/delivery_backoffice_test'],
    ['ODOO_DATABASE_URL', environment.ODOO_DATABASE_URL, '/odoo_mock'],
  ] as const;
  for (const [key, value, pathname] of targets) {
    if (key === 'TEST_DATABASE_URL' && environment.BACKOFFICE_RUNTIME === 'vercel') continue;
    if (value === undefined) {
      context.addIssue({ code: 'custom', path: [key], message: 'The local test database URL is required' });
      continue;
    }
    let url: URL;
    try { url = new URL(value); } catch { continue; } // The URL field already reports malformed input.
    if (environment.BACKOFFICE_RUNTIME === 'vercel') {
      if (!isDirectNeonUrl(url, pathname) || (key === 'ODOO_DATABASE_URL' && url.username !== 'odoo_reader')) {
        context.addIssue({ code: 'custom', path: [key], message: 'Use the named Neon database on a direct TLS connection with sslmode=verify-full and the configured role' });
      }
      continue;
    }
    const allowedHost = environment.BACKOFFICE_RUNTIME === 'docker' ? url.hostname === 'db' : ['127.0.0.1', 'localhost'].includes(url.hostname);
    // Preserve the source-test search_path option without accepting pg query keys that override the destination.
    const allowedOptions = [...url.searchParams.keys()].every((option) => option === 'options') && url.searchParams.getAll('options').length <= 1;
    if (url.protocol !== 'postgresql:' || !allowedHost || url.port !== '55432' || url.pathname !== pathname || !allowedOptions || url.hash !== '') {
      context.addIssue({ code: 'custom', path: [key], message: 'Use the named isolated database on port 55432 and the host permitted by BACKOFFICE_RUNTIME, without URL destination overrides' });
    }
  }
  if (environment.BACKOFFICE_RUNTIME === 'docker' && environment.PORT !== 3001) {
    context.addIssue({ code: 'custom', path: ['PORT'], message: 'Docker local mode requires API port 3001' });
  }
}).transform((environment) => ({
  ...environment,
  HOST: environment.BACKOFFICE_RUNTIME === 'host' ? '127.0.0.1' : '0.0.0.0',
  CREW_FRONTEND_ORIGIN: environment.CREW_FRONTEND_ORIGIN
    ?? (environment.BACKOFFICE_RUNTIME === 'vercel' ? environment.FRONTEND_ORIGIN : 'http://127.0.0.1:3002'),
}));

/** Validates runtime targets without connecting or performing startup side effects. */
export function parseEnvironment(input: unknown) { return Environment.parse(input); }
export function config() { return parseEnvironment(process.env); }
export function applicationUrl(test = false) {
  const environment = config();
  const value = test ? environment.TEST_DATABASE_URL : environment.DATABASE_URL;
  const expected = test ? '/delivery_backoffice_test' : '/delivery_backoffice';
  if (value === undefined || new URL(value).pathname !== expected) throw new Error('Wrong application database target');
  return value;
}
