import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import { HttpException, HttpStatus, UnauthorizedException } from '@nestjs/common';
import { Database } from '../src/database/database';
import { Identity } from '../src/identity/identity';

function createDisconnectedDatabase() {
  const settings = new Map<string, string | undefined>([
    ['BACKOFFICE_RUNTIME', 'host'],
    ['BACKOFFICE_TEST', '1'],
    ['DATABASE_URL', 'postgresql://demo:synthetic-password@127.0.0.1:55432/delivery_backoffice'],
    ['TEST_DATABASE_URL', 'postgresql://demo:synthetic-password@127.0.0.1:55432/delivery_backoffice_test'],
    ['ODOO_DATABASE_URL', 'postgresql://demo:synthetic-password@127.0.0.1:55432/odoo_mock'],
    ['ODOO_SOURCE_MODE', 'mock'],
    ['ODOO_SOURCE_INSTANCE', 'odoo_mock'],
    ['ODOO_SOURCE_TRANSPORT', 'tls'],
    ['ODOO_SOURCE_ALLOWED_ENDPOINT', undefined],
    ['ODOO_SOURCE_USER', undefined],
    ['ODOO_SOURCE_CA_FILE', undefined],
    ['FRONTEND_ORIGIN', 'http://127.0.0.1:3000'],
    ['CREW_FRONTEND_ORIGIN', 'http://127.0.0.1:3002'],
    ['CREW_LAN_ORIGIN', undefined],
  ]);
  const previous = new Map([...settings.keys()].map((key) => [key, process.env[key]]));
  for (const [key, value] of settings) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    return new Database();
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

void test('Backoffice admits two pending logins and releases their slots after credential or lookup failures', async (context) => {
  const database = createDisconnectedDatabase();
  const identity = new Identity(database);
  const lookupError = new Error('Synthetic database lookup failure');
  const firstEmail = 'first@example.test';
  const secondEmail = 'second@example.test';

  let releaseLookup = () => {};
  const lookupGate = new Promise<void>((resolve) => { releaseLookup = resolve; });
  const lookup = context.mock.method(database.source.manager, 'query', async (_sql: string, parameters?: unknown[]) => {
    const email = parameters?.[0];
    if (email === firstEmail || email === secondEmail) await lookupGate;
    if (email === firstEmail) throw lookupError;
    return [];
  });

  const password = 'synthetic-password';
  const invalidCredentials = { name: UnauthorizedException.name, message: 'Invalid email or password' };
  const first = assert.rejects(identity.login({ email: firstEmail, password }), lookupError);
  const second = assert.rejects(identity.login({ email: secondEmail, password }), invalidCredentials);
  const next = { email: 'third@example.test', password };
  try {
    await assert.rejects(identity.login(next), (error: unknown) => {
      assert.ok(error instanceof HttpException);
      assert.equal(error.getStatus(), HttpStatus.TOO_MANY_REQUESTS);
      return true;
    });
    assert.equal(lookup.mock.callCount(), 2);
  } finally {
    releaseLookup();
    await Promise.all([first, second]);
  }

  await Promise.all([
    assert.rejects(identity.login(next), invalidCredentials),
    assert.rejects(identity.login({ email: 'fourth@example.test', password }), invalidCredentials),
  ]);
  assert.equal(lookup.mock.callCount(), 4);
  assert.equal(database.source.isInitialized, false);
});
