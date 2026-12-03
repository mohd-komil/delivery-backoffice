import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import { APP_GUARD } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { configureApplication } from '../src/app';
import { CrewAuthController } from '../src/crew/controller';
import { Database, DatabaseModule } from '../src/database/database';
import { CrewIdentity } from '../src/identity/crew-identity';
import { AccessGuard, IdentityModule } from '../src/identity/identity';
import { VisitEmailActions, VisitEmailController } from '../src/operations/visit-email-actions';
import { VisitEmailSettings, VisitEmailSettingsSchema } from '../src/operations/visit-email-settings';

void test('HTTPS request origins stay scoped to Crew and public confirmation, with a Secure Crew cookie', async (context) => {
  const crew = 'https://127.0.0.1:3442';
  const confirmation = 'https://127.0.0.1:3440';
  const backoffice = 'http://127.0.0.1:3000';
  const environment: Record<string, string | undefined> = {
    BACKOFFICE_RUNTIME: 'host', BACKOFFICE_TEST: '1', PORT: '3001',
    DATABASE_URL: 'postgresql://demo:synthetic-password@127.0.0.1:55432/delivery_backoffice',
    TEST_DATABASE_URL: 'postgresql://demo:synthetic-password@127.0.0.1:55432/delivery_backoffice_test',
    ODOO_DATABASE_URL: 'postgresql://demo:synthetic-password@127.0.0.1:55432/odoo_mock',
    ODOO_SOURCE_MODE: 'mock', ODOO_SOURCE_INSTANCE: 'odoo_mock', ODOO_SOURCE_TRANSPORT: 'tls',
    ODOO_SOURCE_ALLOWED_ENDPOINT: undefined, ODOO_SOURCE_USER: undefined, ODOO_SOURCE_CA_FILE: undefined,
    FRONTEND_ORIGIN: backoffice, CREW_FRONTEND_ORIGIN: crew, CREW_LAN_ORIGIN: undefined,
  };
  const previous = new Map(Object.keys(environment).map((key) => [key, process.env[key]]));
  context.after(() => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  for (const [key, value] of Object.entries(environment)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }

  const settings = VisitEmailSettingsSchema.parse({
    mode: 'local', publicUrl: confirmation, from: 'delivery@example.test',
    tokenSecret: '1'.repeat(64), smtp: { host: 'localhost', port: 1025, secure: false, requireTLS: false },
  });
  const emailSettings = new VisitEmailSettings();
  context.mock.method(emailSettings, 'get', () => settings);
  const publicCommand = context.mock.fn(() => ({ status: 'invalid', visit: null }));
  const crewLogin = context.mock.fn(() => ({
    token: '2'.repeat(64),
    profile: { id: 'a9de96f7-6137-4ab4-8222-38b4a9ec9650', name: 'Synthetic participant', role: 'crew' },
  }));
  const crewLogout = context.mock.fn();
  const module = await Test.createTestingModule({
    imports: [DatabaseModule, IdentityModule], controllers: [CrewAuthController, VisitEmailController],
    providers: [VisitEmailActions, { provide: APP_GUARD, useExisting: AccessGuard }],
  })
    .overrideProvider(Database).useValue({})
    .overrideProvider(CrewIdentity).useValue({
      login: crewLogin,
      authenticate: () => ({ id: 'a9de96f7-6137-4ab4-8222-38b4a9ec9650', role: 'crew' }),
      logout: crewLogout,
    })
    .overrideProvider(VisitEmailSettings).useValue(emailSettings)
    .overrideProvider(VisitEmailActions).useValue({ publicCommand })
    .compile();
  const app = module.createNestApplication<NestExpressApplication>({ logger: false, bodyParser: false });
  context.after(() => app.close());
  configureApplication(app);
  await app.listen(0, '127.0.0.1');
  const base = await app.getUrl();
  const post = (path: string, origin: string) => fetch(`${base}/api/${path}`, {
    method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(5_000),
  });

  const login = await post('crew/auth/login', crew);
  assert.equal(login.status, 201);
  assert.equal(login.headers.get('access-control-allow-origin'), null);
  const cookie = login.headers.get('set-cookie') ?? '';
  for (const option of ['Path=/api/crew', 'Secure', 'HttpOnly', 'SameSite=Strict']) assert.ok(cookie.includes(option));
  assert.equal(cookie.includes('Domain='), false);
  const logout = await post('crew/auth/logout', crew);
  assert.equal(logout.status, 201);
  assert.match(logout.headers.get('set-cookie') ?? '', /crew_session=;.*Path=\/api\/crew.*Secure/u);
  assert.equal((await post('crew/auth/login', confirmation)).status, 403);
  assert.equal((await post('crew/auth/login', 'http://127.0.0.1:3442')).status, 403);
  assert.equal(crewLogin.mock.callCount(), 1);
  assert.equal(crewLogout.mock.callCount(), 1);

  for (const action of ['preview', 'confirm']) {
    const path = `public/visit-confirmation/${action}`;
    const result = await post(path, confirmation);
    assert.equal(result.status, 200);
    assert.equal(result.headers.get('access-control-allow-origin'), confirmation);
    assert.equal(result.headers.get('access-control-allow-credentials'), null);
    assert.equal(result.headers.get('cache-control'), 'private, no-store');
    for (const origin of [crew, backoffice, 'https://127.0.0.1:3441']) {
      const rejected = await post(path, origin);
      assert.equal(rejected.status, 403);
      assert.equal(rejected.headers.get('access-control-allow-origin'), null);
    }
  }
  assert.equal(publicCommand.mock.callCount(), 2);
  const preflight = await fetch(`${base}/api/public/visit-confirmation/confirm`, {
    method: 'OPTIONS', headers: { origin: confirmation, 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type' },
    signal: AbortSignal.timeout(5_000),
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), confirmation);
  assert.equal(preflight.headers.get('access-control-allow-credentials'), null);
  const isolated = await post('auth/login', confirmation);
  assert.equal(isolated.status, 403);
  assert.equal(isolated.headers.get('access-control-allow-origin'), backoffice);
});
