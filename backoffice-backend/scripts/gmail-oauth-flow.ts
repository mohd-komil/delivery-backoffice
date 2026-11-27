import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { lstat, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { z } from 'zod';
import { GMAIL_SEND_SCOPE, GOOGLE_TOKEN_URL, GmailTokenFileSchema } from '../src/operations/gmail-api';

const AUTHORIZATION_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TokenResponse = z.object({ refresh_token: z.string().min(1).max(16000),
  scope: z.string().max(4000), token_type: z.literal('Bearer'), access_token: z.string().min(1).max(16000) });
const GmailGrant = z.object({ refreshToken: z.string().min(1).max(16000), scope: z.literal(GMAIL_SEND_SCOPE) }).strict();
type Grant = z.infer<typeof GmailGrant>;
type ExchangeInput = { clientId: string; clientSecret: string; code: string; verifier: string; redirectUri: string };
type Exchange = (input: ExchangeInput) => Promise<Grant>;

export async function exchangeGmailCode(input: ExchangeInput, fetcher: typeof fetch = fetch): Promise<Grant> {
  try {
    const response = await fetcher(GOOGLE_TOKEN_URL, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({
        client_id: input.clientId, client_secret: input.clientSecret, code: input.code, code_verifier: input.verifier,
        redirect_uri: input.redirectUri, grant_type: 'authorization_code',
      }) });
    if (!response.ok) throw new Error('Token exchange failed');
    const raw: unknown = await response.json();
    const value = TokenResponse.parse(raw);
    if (value.scope.trim() !== GMAIL_SEND_SCOPE) throw new Error('Unexpected OAuth permissions');
    return GmailGrant.parse({ refreshToken: value.refresh_token, scope: value.scope.trim() });
  } catch {
    throw new Error('Google authorization could not be exchanged. Check Gmail API access and authorize again; no token was saved.');
  }
}

/** A short-lived Desktop OAuth callback. It never exposes a callback outside loopback. */
export async function startGmailAuthorization(options: {
  clientId: string; clientSecret: string; sender: string; port?: number; timeoutMs?: number;
}, exchange: Exchange = exchangeGmailCode) {
  const input = z.object({ clientId: z.string().min(1).max(2000), clientSecret: z.string().min(1).max(4000),
    sender: z.string().email(), port: z.number().int().min(0).max(65535).default(4387),
    timeoutMs: z.number().int().min(50).max(600000).default(600000) }).strict().parse(options);
  const state = randomBytes(32).toString('base64url');
  const verifier = randomBytes(64).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  let succeeded: ((grant: Grant) => void) | undefined;
  let failed: ((error: Error) => void) | undefined;
  const result = new Promise<Grant>((resolveResult, rejectResult) => { succeeded = resolveResult; failed = rejectResult; });
  let consumed = false;
  let settled = false;
  let redirectUri = '';
  let timer: ReturnType<typeof setTimeout> | undefined;

  const closeServer = () => new Promise<void>((done) => {
    if (timer) { clearTimeout(timer); timer = undefined; }
    if (!server.listening) { done(); return; }
    server.close(() => done());
    server.closeIdleConnections();
  });
  const finish = (grant: Grant | null, message?: string) => {
    if (settled) return;
    settled = true;
    if (grant) succeeded?.(grant); else failed?.(new Error(message ?? 'Google authorization was cancelled. No token was saved.'));
    void closeServer();
  };
  const server = createServer({ maxHeaderSize: 8192, requestTimeout: 5000, headersTimeout: 5000 }, (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
    response.setHeader('Content-Type', 'text/plain; charset=utf-8');
    if (request.method !== 'GET') { response.writeHead(405).end('Only GET is allowed.'); return; }
    if (request.headers.host !== new URL(redirectUri).host || !request.url?.startsWith('/') || request.url.startsWith('//')) {
      response.writeHead(400).end('Invalid callback destination.'); return;
    }
    const url = new URL(request.url, redirectUri);
    if (url.pathname !== '/') { response.writeHead(404).end('Not found.'); return; }
    if (consumed || settled) { response.writeHead(409).end('This authorization callback was already used.'); return; }
    const returnedState = url.searchParams.get('state');
    if (url.searchParams.getAll('state').length !== 1 || !returnedState || !/^[A-Za-z0-9_-]{43}$/.test(returnedState) ||
      !timingSafeEqual(Buffer.from(returnedState), Buffer.from(state))) {
      response.writeHead(400).end('Invalid authorization state.'); return;
    }
    if (url.searchParams.has('error')) {
      consumed = true;
      response.writeHead(400).end('Google authorization was declined. Return to the setup command.');
      finish(null); return;
    }
    const code = url.searchParams.get('code');
    if (url.searchParams.getAll('code').length !== 1 || !code || code.length > 4096) {
      response.writeHead(400).end('The authorization code is missing or invalid.'); return;
    }
    consumed = true;
    void (async () => {
      try {
        const grant = GmailGrant.parse(await exchange({ clientId: input.clientId, clientSecret: input.clientSecret,
          code, verifier, redirectUri }));
        if (settled) { response.writeHead(410).end('This authorization session expired. Run the setup command again.'); return; }
        response.writeHead(200).end('Google authorization received. Return to the setup command to check that the private token was saved. You may close this tab.');
        finish(grant);
      } catch {
        response.writeHead(400).end('Google authorization failed. No token was saved. Return to the setup command.');
        finish(null, 'Google authorization failed. Check the Google project and authorize again; no token was saved.');
      }
    })();
  });
  server.keepAliveTimeout = 1000;
  try {
    await new Promise<void>((listening, reject) => {
      server.once('error', reject);
      server.listen({ host: '127.0.0.1', port: input.port, exclusive: true }, listening);
    });
  } catch {
    await closeServer();
    throw new Error('The local OAuth callback could not start. Check that its loopback port is free.');
  }
  const address = server.address();
  if (!address || typeof address === 'string') { await closeServer(); throw new Error('The OAuth loopback address is unavailable.'); }
  redirectUri = `http://127.0.0.1:${address.port}/`;
  timer = setTimeout(() => finish(null, 'Google authorization timed out. Run the setup command again; no token was saved.'), input.timeoutMs);
  const authorization = new URL(AUTHORIZATION_URL);
  for (const [key, value] of Object.entries({ client_id: input.clientId, redirect_uri: redirectUri, response_type: 'code',
    scope: GMAIL_SEND_SCOPE, code_challenge: challenge, code_challenge_method: 'S256', state, access_type: 'offline',
    prompt: 'consent', login_hint: input.sender })) authorization.searchParams.set(key, value);
  return { authorizationUrl: authorization.toString(), redirectUri, result,
    cancel: async () => { finish(null); await closeServer(); } };
}

async function ordinaryFile(path: string) {
  const metadata = await lstat(path);
  if (!metadata.isFile() || metadata.isSymbolicLink()) throw new Error('Use an ordinary private token file, not a link.');
}

export async function prepareGmailTokenDestination(path: string, replace: boolean, privateDirectory: string): Promise<string> {
  const absolute = resolve(path);
  const directory = resolve(privateDirectory);
  const parent = await lstat(directory);
  if (!parent.isDirectory() || parent.isSymbolicLink() || dirname(absolute) !== directory) {
    throw new Error('The Gmail token must be saved directly inside the existing private email directory.');
  }
  try {
    await ordinaryFile(absolute);
  } catch (error: unknown) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return absolute;
    throw error;
  }
  if (!replace) throw new Error('A Gmail token already exists. It was retained; use --replace only to explicitly reauthorize.');
  const existing: unknown = JSON.parse(await readFile(absolute, 'utf8'));
  if (!GmailTokenFileSchema.safeParse(existing).success) throw new Error('The existing file is not an owned Gmail token; it was retained.');
  return absolute;
}

export async function saveGmailToken(path: string, value: unknown, replace: boolean, privateDirectory: string): Promise<void> {
  const token = GmailTokenFileSchema.parse(value);
  const absolute = await prepareGmailTokenDestination(path, replace, privateDirectory);
  const content = `${JSON.stringify(token, null, 2)}\n`;
  if (!replace) { await writeFile(absolute, content, { encoding: 'utf8', flag: 'wx', mode: 0o600 }); return; }
  const temporary = `${absolute}.${randomBytes(12).toString('hex')}.tmp`;
  await writeFile(temporary, content, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
  try { await rename(temporary, absolute); }
  catch { await unlink(temporary); throw new Error('The replacement Gmail token could not be saved. The previous token was retained.'); }
}
