import 'dotenv/config';
import { isIP } from 'node:net';
import { z } from 'zod';

const LocalFrontendOrigin = z.enum([
  'http://127.0.0.1:3000', 'http://localhost:3000',
  'http://127.0.0.1:3010', 'http://localhost:3010',
  'http://127.0.0.1:3030', 'http://localhost:3030',
]);
const LocalCrewOrigin = z.enum([
  'http://127.0.0.1:3002', 'http://localhost:3002',
  'https://127.0.0.1:3002', 'https://localhost:3002',
  'http://127.0.0.1:3012', 'http://localhost:3012',
  'http://127.0.0.1:3032', 'http://localhost:3032',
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

function isInternalLanHost(hostname: string) {
  if (isIP(hostname) === 4) {
    const [first, second] = hostname.split('.').map(Number);
    return first === 10 || (first === 172 && second !== undefined && second >= 16 && second <= 31) || (first === 192 && second === 168);
  }
  return hostname.length <= 253 && /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+local$/i.test(hostname);
}

function parseUrl(value: string) {
  try { return new URL(value); } catch { return undefined; }
}

function isCrewLanOrigin(value: string) {
  const origin = parseUrl(value);
  return origin !== undefined && origin.origin === value && origin.protocol === 'http:' && origin.port === '3032'
    && isIP(origin.hostname) === 4 && isInternalLanHost(origin.hostname);
}

export function isExactHttpsOrigin(value: string): boolean {
  const url = parseUrl(value);
  if (!url || url.protocol !== 'https:' || url.origin !== value || url.port === '0') return false;
  const hostname = url.hostname;
  if (hostname === '0.0.0.0' || hostname === '[::]') return false;
  // URL validates IP literals. DNS names may not include wildcards or empty labels.
  return hostname.startsWith('[') || (hostname.length <= 253
    && hostname.split('.').every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)));
}

const Environment = z.object({
  BACKOFFICE_RUNTIME: z.enum(['host', 'docker', 'vercel']).default('host'),
  BACKOFFICE_TEST: z.enum(['0', '1']).default('0'),
  DATABASE_URL: z.string().url(),
  TEST_DATABASE_URL: z.string().url().optional(),
  ODOO_DATABASE_URL: z.string().url(),
  ODOO_SOURCE_MODE: z.enum(['mock', 'odoo18']).default('mock'),
  ODOO_SOURCE_INSTANCE: z.string().regex(/^[a-z][a-z0-9_-]{2,79}$/).default('odoo_mock'),
  ODOO_SOURCE_ALLOWED_ENDPOINT: z.string().url().optional(),
  ODOO_SOURCE_USER: z.string().min(1).max(63).regex(/^[a-zA-Z_][a-zA-Z0-9_$-]*$/).optional(),
  ODOO_SOURCE_TRANSPORT: z.enum(['tls', 'internal-lan']).default('tls'),
  ODOO_SOURCE_CA_FILE: z.string().trim().min(1).optional(),
  PORT: z.coerce.number().int().min(1024).max(65535).default(3001),
  ROUTE_PUBLICATION_ENABLED: z.enum(['false', 'true']).default('false').transform((value) => value === 'true'),
  FRONTEND_ORIGIN: z.string().default('http://127.0.0.1:3000'),
  CREW_FRONTEND_ORIGIN: z.string().optional(),
  CREW_LAN_ORIGIN: z.string().refine(isCrewLanOrigin, 'Use an exact http://RFC1918-IPv4:3032 origin').optional(),
}).superRefine((environment, context) => {
  const crewOrigin = environment.CREW_FRONTEND_ORIGIN;
  if (environment.BACKOFFICE_RUNTIME === 'vercel') {
    if (environment.ODOO_SOURCE_MODE !== 'mock') {
      context.addIssue({ code: 'custom', path: ['ODOO_SOURCE_MODE'], message: 'The Vercel demo uses only the synthetic odoo_mock source' });
    }
    if (!isVercelOrigin(environment.FRONTEND_ORIGIN)) {
      context.addIssue({ code: 'custom', path: ['FRONTEND_ORIGIN'], message: 'Use the exact HTTPS origin of the Vercel project' });
    }
    if (crewOrigin !== undefined && crewOrigin !== environment.FRONTEND_ORIGIN) {
      context.addIssue({ code: 'custom', path: ['CREW_FRONTEND_ORIGIN'], message: 'Both interfaces use the same Vercel origin' });
    }
    if (environment.BACKOFFICE_TEST !== '0' || environment.TEST_DATABASE_URL !== undefined) {
      context.addIssue({ code: 'custom', path: ['BACKOFFICE_TEST'], message: 'Vercel runtime cannot use an isolated local test database' });
    }
  } else {
    if (!LocalFrontendOrigin.safeParse(environment.FRONTEND_ORIGIN).success) {
      context.addIssue({ code: 'custom', path: ['FRONTEND_ORIGIN'], message: 'Use an approved local Backoffice origin' });
    }
    if (crewOrigin !== undefined && !LocalCrewOrigin.safeParse(crewOrigin).success
      && !isCrewLanOrigin(crewOrigin) && !isExactHttpsOrigin(crewOrigin)) {
      context.addIssue({ code: 'custom', path: ['CREW_FRONTEND_ORIGIN'], message: 'Use an exact HTTPS origin, an approved loopback origin, or http://RFC1918-IPv4:3032' });
    }
  }
  if (environment.FRONTEND_ORIGIN.endsWith(':3010') && environment.BACKOFFICE_TEST !== '1') {
    context.addIssue({ code: 'custom', path: ['FRONTEND_ORIGIN'], message: 'The publication browser-demo origin requires the isolated test runtime' });
  }
  if (crewOrigin?.startsWith('http:') && crewOrigin.endsWith(':3012') && environment.BACKOFFICE_TEST !== '1') {
    context.addIssue({ code: 'custom', path: ['CREW_FRONTEND_ORIGIN'], message: 'The route Crew browser-demo origin requires the isolated test runtime' });
  }
  for (const [key, port] of [['FRONTEND_ORIGIN', ':3030'], ['CREW_FRONTEND_ORIGIN', ':3032']] as const) {
    const origin = environment[key];
    if (origin?.startsWith('http:') && origin.endsWith(port) && environment.ODOO_SOURCE_MODE !== 'odoo18') {
      context.addIssue({ code: 'custom', path: [key], message: 'The source integration browser origin requires explicit Odoo 18 mode' });
    }
  }
  if (environment.CREW_LAN_ORIGIN !== undefined && environment.ODOO_SOURCE_MODE !== 'odoo18') {
    context.addIssue({ code: 'custom', path: ['CREW_LAN_ORIGIN'], message: 'The Crew LAN origin requires explicit Odoo 18 mode' });
  }
  if (environment.CREW_LAN_ORIGIN !== undefined && crewOrigin?.startsWith('https:')) {
    context.addIssue({ code: 'custom', path: ['CREW_LAN_ORIGIN'], message: 'An HTTPS Crew origin requires HTTPS for all Crew access' });
  }
  const targets = [
    ['DATABASE_URL', environment.DATABASE_URL, '/delivery_backoffice'],
    ['TEST_DATABASE_URL', environment.TEST_DATABASE_URL, '/delivery_backoffice_test'],
    ['ODOO_DATABASE_URL', environment.ODOO_DATABASE_URL, '/odoo_mock'],
  ] as const;
  for (const [key, value, pathname] of targets) {
    if (key === 'TEST_DATABASE_URL' && environment.BACKOFFICE_RUNTIME === 'vercel') continue;
    if (key === 'ODOO_DATABASE_URL' && environment.ODOO_SOURCE_MODE === 'odoo18' && environment.BACKOFFICE_RUNTIME !== 'vercel') continue;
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
  if (environment.ODOO_SOURCE_MODE === 'mock') {
    if (environment.ODOO_SOURCE_INSTANCE !== 'odoo_mock') {
      context.addIssue({ code: 'custom', path: ['ODOO_SOURCE_INSTANCE'], message: 'Mock mode uses the existing odoo_mock source identity' });
    }
    if (environment.ODOO_SOURCE_ALLOWED_ENDPOINT !== undefined || environment.ODOO_SOURCE_USER !== undefined || environment.ODOO_SOURCE_CA_FILE !== undefined || environment.ODOO_SOURCE_TRANSPORT !== 'tls') {
      context.addIssue({ code: 'custom', path: ['ODOO_SOURCE_MODE'], message: 'External source settings require explicit Odoo 18 mode' });
    }
  } else {
    if (environment.ODOO_SOURCE_INSTANCE === 'odoo_mock') {
      context.addIssue({ code: 'custom', path: ['ODOO_SOURCE_INSTANCE'], message: 'Odoo 18 requires a stable source identity distinct from odoo_mock' });
    }
    const endpoint = environment.ODOO_SOURCE_ALLOWED_ENDPOINT === undefined ? undefined : parseUrl(environment.ODOO_SOURCE_ALLOWED_ENDPOINT);
    const source = parseUrl(environment.ODOO_DATABASE_URL);
    const endpointHostValid = endpoint !== undefined && (isIP(endpoint.hostname) !== 0 || (endpoint.hostname.length <= 253 && /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(endpoint.hostname)));
    if (endpoint === undefined || endpoint.toString() !== environment.ODOO_SOURCE_ALLOWED_ENDPOINT || endpoint.protocol !== 'postgresql:' || !endpointHostValid || endpoint.port === '' || Number(endpoint.port) < 1 || !/^\/[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,62}$/.test(endpoint.pathname) || /[@?#]/.test(environment.ODOO_SOURCE_ALLOWED_ENDPOINT ?? '')) {
      context.addIssue({ code: 'custom', path: ['ODOO_SOURCE_ALLOWED_ENDPOINT'], message: 'Provide the exact approved postgresql://hostname:port/database endpoint without credentials, query or fragment' });
    }
    if (environment.ODOO_SOURCE_USER === undefined) {
      context.addIssue({ code: 'custom', path: ['ODOO_SOURCE_USER'], message: 'Explicitly identify the approved read-only source user' });
    }
    if (source !== undefined) {
      if (endpoint === undefined || source.toString() !== environment.ODOO_DATABASE_URL || source.protocol !== endpoint.protocol || source.hostname !== endpoint.hostname || source.port !== endpoint.port || source.pathname !== endpoint.pathname || /[?#]/.test(environment.ODOO_DATABASE_URL)) {
        context.addIssue({ code: 'custom', path: ['ODOO_DATABASE_URL'], message: 'The source must match the approved endpoint exactly, without URL options or fragments' });
      }
      if (source.username !== environment.ODOO_SOURCE_USER || source.password === '') {
        context.addIssue({ code: 'custom', path: ['ODOO_DATABASE_URL'], message: 'The source must use the explicitly approved reader and a password' });
      }
      if (['/delivery_backoffice', '/delivery_backoffice_test', '/odoo_mock'].includes(source.pathname)) {
        context.addIssue({ code: 'custom', path: ['ODOO_DATABASE_URL'], message: 'Odoo 18 cannot target a local application, test or mock database' });
      }
      if (environment.ODOO_SOURCE_TRANSPORT === 'internal-lan' && !isInternalLanHost(source.hostname)) {
        context.addIssue({ code: 'custom', path: ['ODOO_SOURCE_TRANSPORT'], message: 'Explicit internal LAN transport is limited to RFC1918 IPv4 addresses or .local hostnames' });
      }
    }
    if (environment.ODOO_SOURCE_TRANSPORT === 'internal-lan' && environment.ODOO_SOURCE_CA_FILE !== undefined) {
      context.addIssue({ code: 'custom', path: ['ODOO_SOURCE_CA_FILE'], message: 'A CA file applies only to verified TLS transport' });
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
