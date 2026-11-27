import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, writeFile, unlink, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { z } from 'zod';
import { GmailApiSender, GMAIL_SEND_SCOPE, GOOGLE_TOKEN_URL, GoogleDesktopCredentialsSchema,
  GmailTokenFileSchema, type GmailApiMessage, type GmailRequest } from '../src/operations/gmail-api';
import { VisitEmailSettingsSchema } from '../src/operations/visit-email-settings';
import { renderVisitEmail } from '../src/operations/visit-email-mailer';

const sender = 'sender@example.test';
const recipient = 'approved@example.test';
const clientId = 'synthetic-client.apps.googleusercontent.com';
const credentials = { installed: { client_id: clientId, client_secret: 'synthetic-client-secret',
  auth_uri: 'https://accounts.google.com/o/oauth2/auth', token_uri: GOOGLE_TOKEN_URL, redirect_uris: ['http://localhost'],
} };
const authorization = { version: 1, clientId, sender, scope: GMAIL_SEND_SCOPE, refreshToken: 'synthetic-refresh-token',
  createdAt: '2026-11-19T10:00:00.000Z' };
const response = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status,
  headers: { 'Content-Type': 'application/json' } });

async function fixture(options?: { credentials?: unknown; token?: unknown }) {
  const directory = await mkdtemp(join(tmpdir(), 'delivery-gmail-test-'));
  const credentialsFile = join(directory, 'desktop.json');
  const tokenFile = join(directory, 'authorization.json');
  await writeFile(credentialsFile, JSON.stringify(options?.credentials ?? credentials), { mode: 0o600 });
  await writeFile(tokenFile, JSON.stringify(options?.token ?? authorization), { mode: 0o600 });
  const settings = VisitEmailSettingsSchema.parse({ mode: 'gmail_api', publicUrl: 'http://127.0.0.1:3030', from: sender,
    tokenSecret: 'a'.repeat(64), gmail: { credentialsFile, tokenFile, allowedRecipients: [recipient] } });
  assert.ok(settings.mode === 'gmail_api');
  return { settings, async close() { await unlink(credentialsFile); await unlink(tokenFile); await rmdir(directory); } };
}

function message(): GmailApiMessage {
  return { id: randomUUID(), recipient, subject: 'MOHD delivery confirmation',
    text: 'DEMO team: Marco Romano, Giulia Russo', html: '<p>DEMO team: Marco Romano, Giulia Russo</p>' };
}

void test('Gmail settings require exact pilot recipients and retain existing local SMTP/TLS boundaries', () => {
  const base = { mode: 'gmail_api', publicUrl: 'http://127.0.0.1:3030', from: sender, tokenSecret: 'a'.repeat(64),
    gmail: { credentialsFile: '/private/desktop.json', tokenFile: '/private/token.json', allowedRecipients: [recipient] } };
  assert.ok(VisitEmailSettingsSchema.safeParse(base).success);
  assert.equal(VisitEmailSettingsSchema.safeParse({ ...base, gmail: { ...base.gmail, allowedRecipients: [] } }).success, false);
  assert.equal(VisitEmailSettingsSchema.safeParse({ ...base, gmail: { ...base.gmail, allowedRecipients: ['*'] } }).success, false);
  assert.equal(VisitEmailSettingsSchema.safeParse({ ...base, smtp: { host: 'mailpit', port: 1025, secure: false, requireTLS: false } }).success, false);
  assert.equal(VisitEmailSettingsSchema.safeParse({ ...base, publicUrl: 'http://customer.example.test' }).success, false);
  const local = { mode: 'local', publicUrl: 'http://127.0.0.1:3030', from: sender, tokenSecret: 'b'.repeat(64),
    smtp: { host: 'mailpit', port: 1025, secure: false, requireTLS: false } };
  assert.ok(VisitEmailSettingsSchema.safeParse(local).success);
  assert.equal(VisitEmailSettingsSchema.safeParse({ ...local, mode: 'smtp', smtp: { ...local.smtp, host: 'smtp.example.test' } }).success, false);
  assert.ok(VisitEmailSettingsSchema.safeParse({ ...local, mode: 'smtp', smtp: { ...local.smtp, host: 'smtp.example.test', requireTLS: true } }).success);
});

void test('Desktop OAuth metadata cannot choose another token endpoint, scope or web client type', () => {
  assert.ok(GoogleDesktopCredentialsSchema.safeParse(credentials).success);
  assert.equal(GoogleDesktopCredentialsSchema.safeParse({ installed: { ...credentials.installed, token_uri: 'https://attacker.example.test/token' } }).success, false);
  assert.equal(GoogleDesktopCredentialsSchema.safeParse({ web: credentials.installed }).success, false);
  assert.ok(GmailTokenFileSchema.safeParse(authorization).success);
  assert.equal(GmailTokenFileSchema.safeParse({ ...authorization, scope: 'https://mail.google.com/' }).success, false);
});

void test('Gmail refreshes only against fixed Google endpoints and sends MIME with the actual teams and stable Message-ID', async () => {
  const f = await fixture();
  const calls: { url: string; init: RequestInit }[] = [];
  const request: GmailRequest = (url, init) => {
    calls.push({ url, init });
    return Promise.resolve(url === GOOGLE_TOKEN_URL ? response({ access_token: 'synthetic-access-token', token_type: 'Bearer', expires_in: 3600, scope: GMAIL_SEND_SCOPE })
      : response({ id: 'gmail-message-id' }));
  };
  try {
    const deliveryMessage = { id: randomUUID(), recipient, customerName: 'DEMO Client', pickingName: 'DEMO/OUT/EMAIL',
      startsAt: '2026-11-20T08:00:00.000Z', endsAt: '2026-11-20T09:00:00.000Z', address: 'DEMO address',
      link: 'http://127.0.0.1:3030/confirm-visit#token=synthetic-capability',
      crews: [{ name: 'DEMO Catania team', participants: ['Marco Romano', 'Giulia Russo'] },
        { name: 'DEMO Installation team', participants: ['Luca Bianchi'] }] };
    const email = { id: deliveryMessage.id, recipient, ...renderVisitEmail(deliveryMessage) };
    const gmail = new GmailApiSender(request);
    await gmail.send(f.settings, email);
    await gmail.send(f.settings, email);
    assert.equal(calls.length, 3, 'The same valid access token is reused between invitation retries');
    const grant = calls[0]; assert.ok(grant);
    assert.equal(grant.url, 'https://oauth2.googleapis.com/token');
    const grantBody = new URLSearchParams(z.string().parse(grant.init.body));
    assert.equal(grantBody.get('grant_type'), 'refresh_token');
    assert.equal(grantBody.get('client_id'), clientId);
    assert.equal(grantBody.get('refresh_token'), 'synthetic-refresh-token');
    for (const call of calls.slice(1)) {
      assert.equal(call.url, 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send');
      assert.equal(call.init.redirect, 'error');
      assert.ok(call.init.signal instanceof AbortSignal);
      assert.equal(new Headers(call.init.headers).get('Authorization'), 'Bearer synthetic-access-token');
      const value: unknown = JSON.parse(z.string().parse(call.init.body));
      const raw = z.object({ raw: z.string().regex(/^[A-Za-z0-9_-]+$/) }).strict().parse(value).raw;
      const mime = Buffer.from(raw, 'base64url').toString('utf8');
      const header = mime.split('\r\n\r\n')[0]; assert.ok(header);
      const unfolded = header.replace(/\r\n[ \t]+/g, ' ');
      assert.ok(unfolded.includes(`Message-ID: <visit-confirmation-${email.id}@delivery.local>`));
      assert.ok(unfolded.includes(`From: ${sender}`)); assert.ok(unfolded.includes(`To: ${recipient}`));
      assert.ok(mime.includes('Marco Romano')); assert.ok(mime.includes('Giulia Russo')); assert.ok(mime.includes('Luca Bianchi'));
      assert.ok(mime.includes('DEMO Catania team')); assert.ok(mime.includes('DEMO Installation team'));
      assert.equal(mime.includes('synthetic-refresh-token'), false);
      assert.equal(mime.includes('synthetic-client-secret'), false);
      assert.equal(mime.includes('synthetic-access-token'), false);
    }
  } finally { await f.close(); }
});

void test('An unapproved recipient and invalid headers fail before OAuth or Gmail requests', async () => {
  const f = await fixture();
  let requests = 0;
  const gmail = new GmailApiSender(() => { requests++; return Promise.reject(new Error('Unexpected request')); });
  try {
    await assert.rejects(gmail.send(f.settings, { ...message(), recipient: 'source-customer@example.test' }), /Gmail delivery failed/);
    await assert.rejects(gmail.send(f.settings, { ...message(), subject: 'Message\r\nBcc: hidden@example.test' }), /Gmail delivery failed/);
    await assert.rejects(gmail.send(f.settings, { ...message(), id: 'bad\r\nBcc: hidden@example.test' }), /Gmail delivery failed/);
    assert.equal(requests, 0);
  } finally { await f.close(); }
});

void test('A saved OAuth connection must match both the client and the configured sender', async () => {
  for (const changed of [{ ...authorization, sender: 'another@example.test' },
    { ...authorization, clientId: 'other-client.apps.googleusercontent.com' }, { ...authorization, scope: 'openid' }]) {
    const f = await fixture({ token: changed });
    let requests = 0;
    try {
      const gmail = new GmailApiSender(() => { requests++; return Promise.reject(new Error('Unexpected request')); });
      await assert.rejects(gmail.send(f.settings, message()), /Gmail delivery failed/);
      assert.equal(requests, 0);
    } finally { await f.close(); }
  }
});

void test('A rejected access token is refreshed once; ambiguous send failures are left for the durable invitation retry', async () => {
  const f = await fixture();
  let grants = 0;
  let sends = 0;
  try {
    const gmail = new GmailApiSender((url) => {
      if (url === GOOGLE_TOKEN_URL) return Promise.resolve(response({ access_token: `access-${++grants}`, token_type: 'Bearer', expires_in: 3600 }));
      return Promise.resolve(++sends === 1 ? response({ error: 'expired' }, 401) : response({ id: 'accepted-after-refresh' }));
    });
    await gmail.send(f.settings, message());
    assert.equal(grants, 2); assert.equal(sends, 2);
    let attempts = 0;
    const failed = new GmailApiSender((url) => {
      if (url === GOOGLE_TOKEN_URL) return Promise.resolve(response({ access_token: 'accepted-token', token_type: 'Bearer', expires_in: 3600 }));
      attempts++;
      return Promise.resolve(response({ error: 'Private link: synthetic-capability' }, 503));
    });
    await assert.rejects(failed.send(f.settings, message()), (error: unknown) => error instanceof Error &&
      error.message === 'Gmail delivery failed; check the private connection and approved recipient');
    assert.equal(attempts, 1);
  } finally { await f.close(); }
});

void test('Malformed, oversized and wrong-scope Google replies are rejected without exposing their content', async () => {
  const f = await fixture();
  try {
    for (const reply of [{ access_token: 'token', expires_in: 3600, token_type: 'Bearer', scope: 'https://mail.google.com/' },
      { access_token: 'token', expires_in: 0, token_type: 'Bearer' }, { access_token: 'token\r\ninjected', expires_in: 3600, token_type: 'Bearer' }]) {
      const gmail = new GmailApiSender(() => Promise.resolve(response(reply)));
      await assert.rejects(gmail.send(f.settings, message()), /Gmail delivery failed/);
    }
    const oversized = new GmailApiSender(() => Promise.resolve(new Response('x'.repeat(65537))));
    await assert.rejects(oversized.send(f.settings, message()), /Gmail delivery failed/);
    const malformed = new GmailApiSender((url) => Promise.resolve(url === GOOGLE_TOKEN_URL
      ? response({ access_token: 'token', expires_in: 3600, token_type: 'Bearer' }) : response({ labelIds: [] })));
    await assert.rejects(malformed.send(f.settings, message()), /Gmail delivery failed/);
  } finally { await f.close(); }
});
