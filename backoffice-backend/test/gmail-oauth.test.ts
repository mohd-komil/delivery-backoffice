import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { mkdtemp, readFile, readdir, rmdir, stat, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { GMAIL_SEND_SCOPE, GOOGLE_TOKEN_URL, GmailTokenFileSchema } from '../src/operations/gmail-api';
import { exchangeGmailCode, prepareGmailTokenDestination, saveGmailToken, startGmailAuthorization } from '../scripts/gmail-oauth-flow';

const grant = { refreshToken: 'synthetic-private-refresh-token', scope: GMAIL_SEND_SCOPE } satisfies Awaited<ReturnType<typeof exchangeGmailCode>>;
const options = { clientId: 'synthetic.apps.googleusercontent.com', clientSecret: 'synthetic-private-client-secret',
  sender: 'test@example.test', port: 0, timeoutMs: 5000 };
function callback(session: Awaited<ReturnType<typeof startGmailAuthorization>>, code = 'synthetic-code') {
  const url = new URL(session.redirectUri);
  url.searchParams.set('state', new URL(session.authorizationUrl).searchParams.get('state') ?? '');
  url.searchParams.set('code', code);
  return url;
}

void test('Desktop OAuth binds loopback, requests send-only offline consent and binds code exchange to PKCE', async (context) => {
  let calls = 0;
  const session = await startGmailAuthorization(options, (input) => {
    calls++;
    const authorization = new URL(session.authorizationUrl);
    assert.equal(input.clientId, options.clientId);
    assert.equal(input.clientSecret, options.clientSecret);
    assert.equal(input.code, 'synthetic-code');
    assert.equal(input.redirectUri, session.redirectUri);
    assert.match(input.verifier, /^[A-Za-z0-9_-]{86}$/);
    assert.equal(createHash('sha256').update(input.verifier).digest('base64url'), authorization.searchParams.get('code_challenge'));
    return Promise.resolve(grant);
  });
  void session.result.catch(() => undefined);
  context.after(() => session.cancel());
  const authorization = new URL(session.authorizationUrl);
  assert.equal(authorization.origin, 'https://accounts.google.com');
  assert.equal(authorization.pathname, '/o/oauth2/v2/auth');
  assert.equal(authorization.searchParams.get('scope'), GMAIL_SEND_SCOPE);
  assert.equal(authorization.searchParams.get('access_type'), 'offline');
  assert.equal(authorization.searchParams.get('prompt'), 'consent');
  assert.equal(authorization.searchParams.get('login_hint'), options.sender);
  assert.equal(authorization.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(authorization.searchParams.has('client_secret'), false);
  assert.equal(authorization.searchParams.has('code_verifier'), false);
  assert.equal(new URL(session.redirectUri).hostname, '127.0.0.1');
  const response = await fetch(callback(session));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
  assert.ok(!(await response.text()).includes(grant.refreshToken));
  assert.deepEqual(await session.result, grant);
  assert.equal(calls, 1);
});

void test('invalid, duplicate and Unicode states, foreign Host, paths and methods cannot consume the OAuth session', async (context) => {
  let calls = 0;
  const session = await startGmailAuthorization(options, () => { calls++; return Promise.resolve(grant); });
  void session.result.catch(() => undefined);
  context.after(() => session.cancel());
  for (const state of ['wrong-state', 'é'.repeat(43)]) {
    const url = callback(session); url.searchParams.set('state', state);
    assert.equal((await fetch(url)).status, 400);
  }
  const duplicate = callback(session); duplicate.searchParams.append('state', 'another-state');
  assert.equal((await fetch(duplicate)).status, 400);
  assert.equal((await fetch(callback(session), { method: 'POST' })).status, 405);
  assert.equal((await fetch(new URL('/unexpected', session.redirectUri))).status, 404);
  const foreignHostStatus = await new Promise<number>((resolveStatus, reject) => {
    const request = httpRequest(callback(session), { headers: { Host: 'untrusted.example.test' } }, (response) => {
      response.resume(); resolveStatus(response.statusCode ?? 0);
    });
    request.once('error', reject); request.end();
  });
  assert.equal(foreignHostStatus, 400);
  assert.equal(calls, 0);
  assert.equal((await fetch(callback(session))).status, 200);
  assert.deepEqual(await session.result, grant);
  assert.equal(calls, 1);
});

void test('a callback can be consumed once even while Google token exchange is still in flight', async (context) => {
  let release: (() => void) | undefined;
  let started: (() => void) | undefined;
  const hold = new Promise<void>((resolve) => { release = resolve; });
  const exchanging = new Promise<void>((resolve) => { started = resolve; });
  let calls = 0;
  const session = await startGmailAuthorization(options, async () => { calls++; started?.(); await hold; return grant; });
  void session.result.catch(() => undefined);
  context.after(() => session.cancel());
  const first = fetch(callback(session));
  await exchanging;
  assert.equal((await fetch(callback(session))).status, 409);
  assert.equal(calls, 1);
  release?.();
  assert.equal((await first).status, 200);
  assert.deepEqual(await session.result, grant);
});

void test('denied consent and timeout end the setup without exposing Google error details or a token', async () => {
  const denied = await startGmailAuthorization(options, () => Promise.resolve(grant));
  const rejection = assert.rejects(denied.result, /authorization was cancelled/);
  const url = callback(denied); url.searchParams.delete('code');
  url.searchParams.set('error', 'access_denied'); url.searchParams.set('error_description', 'private-provider-detail');
  const response = await fetch(url);
  assert.equal(response.status, 400);
  assert.ok(!(await response.text()).includes('private-provider-detail'));
  await rejection;
  await denied.cancel();
  const timed = await startGmailAuthorization({ ...options, timeoutMs: 50 }, () => Promise.resolve(grant));
  await assert.rejects(timed.result, /timed out/);
  await timed.cancel();
  await assert.rejects(fetch(timed.redirectUri));
});

void test('code exchange pins Google, forbids redirects, validates the actual scope and redacts provider failures', async () => {
  const input = { clientId: options.clientId, clientSecret: options.clientSecret, code: 'synthetic-code',
    verifier: 'synthetic-verifier', redirectUri: 'http://127.0.0.1:4387/' };
  const fetcher: typeof fetch = (url, init) => {
    assert.equal(url, GOOGLE_TOKEN_URL);
    assert.equal(init?.redirect, 'error');
    assert.equal(init?.method, 'POST');
    assert.ok(init.body instanceof URLSearchParams);
    assert.equal(init.body.get('code_verifier'), input.verifier);
    assert.equal(init.body.get('grant_type'), 'authorization_code');
    assert.equal(init.body.get('redirect_uri'), input.redirectUri);
    return Promise.resolve(Response.json({ refresh_token: grant.refreshToken, scope: GMAIL_SEND_SCOPE,
      token_type: 'Bearer', access_token: 'synthetic-access-token' }));
  };
  assert.deepEqual(await exchangeGmailCode(input, fetcher), grant);
  for (const scope of ['https://mail.google.com/', `${GMAIL_SEND_SCOPE} openid`, '']) {
    await assert.rejects(exchangeGmailCode(input, () => Promise.resolve(Response.json({ refresh_token: 'private',
      token_type: 'Bearer', access_token: 'private', scope }))), /could not be exchanged/);
  }
  await assert.rejects(exchangeGmailCode(input, () => Promise.resolve(Response.json({ scope: GMAIL_SEND_SCOPE }))), /could not be exchanged/);
  await assert.rejects(exchangeGmailCode(input, () => Promise.reject(new Error('private-code-secret-token'))), (error: unknown) =>
    error instanceof Error && !error.message.includes('private-code-secret-token') && error.message.includes('no token was saved'));
});

void test('token output is private and exclusive; replacement and paths cannot overwrite unrelated files', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'gmail-oauth-owned-'));
  const path = join(directory, 'gmail-token.json');
  const token = { version: 1, clientId: options.clientId, sender: options.sender, scope: GMAIL_SEND_SCOPE,
    refreshToken: grant.refreshToken, createdAt: new Date().toISOString() };
  try {
    await saveGmailToken(path, token, false, directory);
    const raw: unknown = JSON.parse(await readFile(path, 'utf8'));
    assert.deepEqual(GmailTokenFileSchema.parse(raw), token);
    if (process.platform !== 'win32') assert.equal((await stat(path)).mode & 0o777, 0o600);
    await assert.rejects(saveGmailToken(path, { ...token, refreshToken: 'replacement' }, false, directory), /already exists/);
    assert.equal(GmailTokenFileSchema.parse(JSON.parse(await readFile(path, 'utf8'))).refreshToken, grant.refreshToken);
    await saveGmailToken(path, { ...token, refreshToken: 'replacement' }, true, directory);
    assert.equal(GmailTokenFileSchema.parse(JSON.parse(await readFile(path, 'utf8'))).refreshToken, 'replacement');
    await assert.rejects(prepareGmailTokenDestination(join(directory, '../outside.json'), true, directory), /private email directory/);
    const unrelated = join(directory, 'unrelated.json'); await writeFile(unrelated, '{"unrelated":"retain"}');
    await assert.rejects(saveGmailToken(unrelated, token, true, directory), /not an owned Gmail token/);
    assert.equal(await readFile(unrelated, 'utf8'), '{"unrelated":"retain"}');
    assert.deepEqual((await readdir(directory)).sort(), ['gmail-token.json', 'unrelated.json']);
  } finally {
    // Only flat files created inside this test-owned directory are removed.
    for (const file of await readdir(directory, { withFileTypes: true })) {
      assert.ok(file.isFile()); await unlink(join(directory, file.name));
    }
    await rmdir(directory);
  }
});
