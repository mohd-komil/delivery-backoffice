import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ExecutionContextHost } from '@nestjs/core/helpers/execution-context-host';
import { Database } from '../src/database/database';
import { CrewIdentity } from '../src/identity/crew-identity';
import { AccessGuard, CrewAccess, Identity, Public } from '../src/identity/identity';
import { VisitEmailSettings } from '../src/operations/visit-email-settings';

@Public()
class PublicOriginEndpoints {
  @CrewAccess() crew(this: void) {}
  backoffice(this: void) {}
}

class ProtectedOriginEndpoints {
  @CrewAccess() crew(this: void) {}
  backoffice(this: void) {}
}

const participantId = 'a9de96f7-6137-4ab4-8222-38b4a9ec9650';
const otherParticipantId = '30241f92-3c0c-419b-8d4a-c04fb247800f';

/** Fixed test authentication leaves the real AccessGuard and participant policy active. */
class FixedCrewIdentity extends CrewIdentity {
  constructor(database: Database, private readonly authenticated: boolean) { super(database); }

  override authenticate() {
    if (!this.authenticated) return Promise.reject(new UnauthorizedException('Crew session expired'));
    return Promise.resolve({ id: participantId, name: 'Synthetic crew participant', role: 'crew' as const });
  }
}

function requestContext(method: string, origin: string | undefined, crew = true, protectedRoute = false) {
  const controller = protectedRoute ? ProtectedOriginEndpoints : PublicOriginEndpoints;
  const handler = crew ? controller.prototype.crew : controller.prototype.backoffice;
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (origin !== undefined) headers.origin = origin;
  const context = new ExecutionContextHost([{ method, headers }], controller, handler);
  context.setType('http');
  return context;
}

void test('real request guard accepts PC and approved LAN Crew origins without broadening other access', { concurrency: false }, async (suite) => {
  const pc = 'http://127.0.0.1:3032';
  const lan = 'http://172.20.10.2:3032';
  const backoffice = 'http://127.0.0.1:3030';
  const values = {
    BACKOFFICE_RUNTIME: 'host', BACKOFFICE_TEST: '0',
    DATABASE_URL: 'postgresql://demo:synthetic-password@127.0.0.1:55432/delivery_backoffice',
    TEST_DATABASE_URL: 'postgresql://demo:synthetic-password@127.0.0.1:55432/delivery_backoffice_test',
    ODOO_SOURCE_MODE: 'odoo18', ODOO_SOURCE_INSTANCE: 'crew-origin-test',
    ODOO_SOURCE_ALLOWED_ENDPOINT: 'postgresql://source.example.test:15433/customer_snapshot',
    ODOO_SOURCE_USER: 'source_reader', ODOO_SOURCE_TRANSPORT: 'tls',
    ODOO_DATABASE_URL: 'postgresql://source_reader:synthetic-password@source.example.test:15433/customer_snapshot',
    FRONTEND_ORIGIN: backoffice, CREW_FRONTEND_ORIGIN: pc,
  };
  const keys = [...Object.keys(values), 'CREW_LAN_ORIGIN', 'ODOO_SOURCE_CA_FILE'];
  const original = new Map(keys.map((key) => [key, process.env[key]]));
  Object.assign(process.env, values);
  delete process.env['CREW_LAN_ORIGIN'];
  delete process.env['ODOO_SOURCE_CA_FILE'];
  try {
    const database = new Database(); // Constructs metadata only; no initialization, connection or queries.
    const settings = new VisitEmailSettings();
    const guard = new AccessGuard(new Identity(database), new CrewIdentity(database), new Reflector(), settings);
    await suite.test('missing Origin never passes when optional LAN origin is absent', async () => {
      await assert.rejects(guard.canActivate(requestContext('POST', undefined)), ForbiddenException);
      assert.equal(await guard.canActivate(requestContext('POST', pc)), true);
      await assert.rejects(guard.canActivate(requestContext('POST', lan)), ForbiddenException);
    });

    process.env['CREW_LAN_ORIGIN'] = lan;
    await suite.test('PC and one configured LAN origin work concurrently on public Crew commands', async () => {
      for (const origin of [pc, lan]) assert.equal(await guard.canActivate(requestContext('POST', origin)), true);
    });
    await suite.test('LAN approval preserves Crew authentication for protected routes', async () => {
      for (const origin of [pc, lan]) {
        await assert.rejects(guard.canActivate(requestContext('POST', origin, true, true)), UnauthorizedException);
        await assert.rejects(guard.canActivate(requestContext('GET', origin, true, true)), UnauthorizedException);
      }
    });
    await suite.test('unknown and malformed origins remain forbidden on Crew reads and commands', async () => {
      for (const origin of ['http://172.20.10.3:3032', 'http://192.168.0.235:3032', 'http://localhost:3032',
        'http://172.20.10.2:3030', `${lan}/`, `${lan}.other.example`, 'https://other.example', 'null', '']) {
        for (const method of ['GET', 'POST']) await assert.rejects(guard.canActivate(requestContext(method, origin)), ForbiddenException);
      }
      await assert.rejects(guard.canActivate(requestContext('POST', undefined)), ForbiddenException);
    });
    await suite.test('Backoffice commands still require only the configured Backoffice origin', async () => {
      assert.equal(await guard.canActivate(requestContext('POST', backoffice, false)), true);
      for (const origin of [pc, lan, undefined]) {
        await assert.rejects(guard.canActivate(requestContext('POST', origin, false)), ForbiddenException);
      }
    });
    await suite.test('the optional origin does not bypass JSON command requirements', async () => {
      const context = new ExecutionContextHost([{ method: 'POST', headers: { origin: lan, 'content-type': 'text/plain' } }],
        PublicOriginEndpoints, PublicOriginEndpoints.prototype.crew);
      await assert.rejects(guard.canActivate(context), ForbiddenException);
    });
    await suite.test('queued actions accept a matching participant and preserve header-free requests', async () => {
      const authenticatedGuard = new AccessGuard(new Identity(database), new FixedCrewIdentity(database, true), new Reflector(), settings);
      for (const expectedParticipant of [participantId, undefined]) {
        const headers: Record<string, string> = { origin: pc, 'content-type': 'application/json' };
        if (expectedParticipant !== undefined) headers['x-crew-participant-id'] = expectedParticipant;
        const context = new ExecutionContextHost([{ method: 'POST', headers }],
          ProtectedOriginEndpoints, ProtectedOriginEndpoints.prototype.crew);
        assert.equal(await authenticatedGuard.canActivate(context), true);
      }
    });
    await suite.test('queued actions from another account and malformed participant headers return 403', async () => {
      const authenticatedGuard = new AccessGuard(new Identity(database), new FixedCrewIdentity(database, true), new Reflector(), settings);
      for (const expectedParticipant of [otherParticipantId, '', 'not-a-uuid', `${participantId}, ${participantId}`]) {
        const context = new ExecutionContextHost([{ method: 'POST', headers: {
          origin: pc, 'content-type': 'application/json', 'x-crew-participant-id': expectedParticipant,
        } }], ProtectedOriginEndpoints, ProtectedOriginEndpoints.prototype.crew);
        await assert.rejects(authenticatedGuard.canActivate(context), (error: unknown) => {
          assert.ok(error instanceof ForbiddenException);
          assert.equal(error.getStatus(), 403);
          assert.deepEqual(error.getResponse(), {
            code: 'CREW_ACCOUNT_CHANGED', message: 'Sign in to the account that saved this action.',
          });
          return true;
        });
      }
    });
    await suite.test('a claimed participant never establishes authentication or changes an anonymous 401', async () => {
      const anonymousGuard = new AccessGuard(new Identity(database), new FixedCrewIdentity(database, false), new Reflector(), settings);
      for (const expectedParticipant of [participantId, otherParticipantId, 'not-a-uuid']) {
        const context = new ExecutionContextHost([{ method: 'POST', headers: {
          origin: pc, 'content-type': 'application/json', 'x-crew-participant-id': expectedParticipant,
        } }], ProtectedOriginEndpoints, ProtectedOriginEndpoints.prototype.crew);
        await assert.rejects(anonymousGuard.canActivate(context), (error: unknown) => {
          assert.ok(error instanceof UnauthorizedException);
          assert.equal(error.getStatus(), 401);
          return true;
        });
      }
    });
    assert.equal(database.source.isInitialized, false);
  } finally {
    for (const [key, value] of original) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});
