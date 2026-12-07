import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DataSource, type EntitySubscriberInterface } from 'typeorm';
import { z } from 'zod';
import { AppModule, configureApplication } from '../src/app';
import { applicationUrl, config } from '../src/config';
import { applicationMigrations, Database, makeDataSource, rows } from '../src/database/database';
import { hashPassword } from '../src/identity/identity';
import { RouteDraftInputSchema } from '../src/routing/contracts';
import { GoogleRoads } from '../src/routing/google-maps';
import { RouteCatalogueSchema, RouteDraftListSchema } from '../src/routing/http-contracts';

class CatalogueDatabase extends Database {
  override readonly source: DataSource;

  constructor(schema: string) {
    super();
    this.source = new DataSource({
      type: 'postgres', url: applicationUrl(true), schema, entities: [], migrations: applicationMigrations,
      synchronize: false, logging: false, extra: { options: `-c search_path=${schema}`, application_name: schema },
    });
  }
}

const fixtureId = (number: number) => `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`;
const initialTime = '2032-11-18T08:00:00.000Z';
const publicationTime = '2032-11-19T08:00:00.000Z';
const revisionTime = '2032-11-20T08:00:00.000Z';
const draft = (name: string) => RouteDraftInputSchema.parse({
  name, departAt: initialTime, crewId: null, vehicleId: null,
  startPointId: 'warehouse-catania', endPointId: 'warehouse-catania', stops: [], manualEstimates: [],
});

void test('route catalogue pages all saved routes with real guards and a consistent isolated PostgreSQL snapshot', async (context) => {
  const schema = `route_catalogue_${randomUUID().replaceAll('-', '')}`;
  assert.match(schema, /^route_catalogue_[0-9a-f]{32}$/);
  const control = makeDataSource(true);
  const database = new CatalogueDatabase(schema);
  const password = randomBytes(24).toString('base64url');
  let app: NestExpressApplication | undefined;
  let created = false;
  let base = '';
  let operatorCookie = '';
  let adminCookie = '';
  let roadCalls = 0;

  async function request(path: string, cookie = operatorCookie, body?: unknown) {
    const response = await fetch(`${base}/api${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { Origin: config().FRONTEND_ORIGIN, Cookie: cookie, 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const value: unknown = await response.json();
    return { response, value };
  }

  async function catalogue(query = '', cookie = operatorCookie) {
    const result = await request(`/routes/catalogue${query}`, cookie);
    assert.equal(result.response.status, 200, JSON.stringify(result.value));
    assert.equal(result.response.headers.get('cache-control'), 'private, no-store');
    return RouteCatalogueSchema.parse(result.value);
  }

  async function insertDraft(number: number, name: string, at = initialTime) {
    await database.source.query(`INSERT INTO route_draft(id,version,data,create_fingerprint,created_at,updated_at)
      VALUES($1,1,$2::jsonb,$3,$4,$4)`, [fixtureId(number), JSON.stringify(draft(name)), 'a'.repeat(64), at]);
  }

  try {
    await control.initialize();
    assert.equal((await rows(control.manager, z.object({ name: z.literal('delivery_backoffice_test'), port: z.literal(55432) }),
      'SELECT current_database() AS name, inet_server_port() AS port')).length, 1);
    await control.query(`CREATE SCHEMA "${schema}"`);
    created = true;
    await database.source.initialize();
    await database.source.runMigrations({ transaction: 'all' });
    const passwordHash = await hashPassword(password);
    for (const role of ['operator', 'admin'] as const) {
      await database.source.query('INSERT INTO app_user(id,email,name,role,password_hash) VALUES($1,$2,$3,$4,$5)',
        [randomUUID(), `catalogue-${role}@example.test`, `DEMO Catalogue ${role}`, role, passwordHash]);
    }
    await database.source.destroy();
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(Database).useValue(database)
      .overrideProvider(GoogleRoads).useValue(new GoogleRoads({
        settings: { browserKey: 'test-browser-key', routesKey: 'test-server-key' },
        compute: () => { roadCalls++; throw new Error('Route catalogue must not call a road provider'); },
      })).compile();
    app = module.createNestApplication<NestExpressApplication>({ logger: false, bodyParser: false });
    configureApplication(app);
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
    for (const role of ['operator', 'admin'] as const) {
      const result = await request('/auth/login', '', { email: `catalogue-${role}@example.test`, password });
      assert.equal(result.response.status, 201);
      const cookie = result.response.headers.get('set-cookie')?.split(';')[0];
      assert.ok(cookie);
      if (role === 'operator') operatorCookie = cookie;
      else adminCookie = cookie;
    }

    await context.test('handles an empty catalogue and rejects missing backoffice authentication', async () => {
      assert.deepEqual(await catalogue('?page=15'), {
        drafts: [], pagination: { page: 1, pageSize: 10, total: 0, totalPages: 1 }, totalDrafts: 0,
      });
      assert.equal((await request('/routes/catalogue', '')).response.status, 401);
      assert.equal((await request('/routes/catalogue', 'crew_session=invalid')).response.status, 401);
      assert.equal((await catalogue('', adminCookie)).totalDrafts, 0);
    });

    for (let number = 1; number <= 105; number++) await insertDraft(number, `Route ${String(number).padStart(3, '0')}`);
    await insertDraft(106, 'Route %_ literal');
    await insertDraft(107, "Via Càtania's route");
    await insertDraft(108, 'Original title');
    const published = draft('Published route');
    await database.source.query(`INSERT INTO route_publication(id,version,draft_version,status,data,request_id,command_fingerprint,created_at)
      VALUES($1,1,1,'published',$2::jsonb,$3,$4,$5)`,
    [fixtureId(108), JSON.stringify({ draft: published }), randomUUID(), 'b'.repeat(64), publicationTime]);
    await database.source.query(`INSERT INTO route_revision(route_id,version,status,data,runtime,actor_id,actor_name,action,at)
      VALUES($1,1,'published',$2::jsonb,'{}'::jsonb,$3,'DEMO operator','publish',$4)`,
    [fixtureId(108), JSON.stringify({ draft: published }), randomUUID(), revisionTime]);

    await context.test('defaults to ten and reaches routes beyond the legacy hundred with deterministic ties', async () => {
      const first = await catalogue();
      assert.deepEqual(first.pagination, { page: 1, pageSize: 10, total: 108, totalPages: 11 });
      assert.equal(first.totalDrafts, 108);
      assert.deepEqual(first.drafts.map(({ id }) => id), [fixtureId(108), ...Array.from({ length: 9 }, (_, i) => fixtureId(i + 1))]);
      assert.equal(first.drafts[0]?.name, 'Published route');
      assert.equal(first.drafts[0]?.updatedAt, revisionTime);
      assert.equal(first.drafts[0]?.status, 'published');
      assert.ok(first.drafts.slice(1).every(({ status }) => status === 'draft'));
      const ids: string[] = [];
      for (let page = 1; page <= 11; page++) {
        const result = await catalogue(`?page=${page}`);
        assert.equal(result.pagination.page, page);
        ids.push(...result.drafts.map(({ id }) => id));
      }
      assert.equal(ids.length, 108);
      assert.equal(new Set(ids).size, 108);
      assert.ok(ids.includes(fixtureId(107)), 'A route after the hundredth result remains accessible');
      assert.deepEqual((await catalogue('?page=9007199254740991')).pagination, { page: 11, pageSize: 10, total: 108, totalPages: 11 });
      const largePage = await catalogue('?page=3&pageSize=50');
      assert.deepEqual(largePage.pagination, { page: 3, pageSize: 50, total: 108, totalPages: 3 });
      assert.equal(largePage.drafts.length, 8);
      const legacy = await request('/routes');
      assert.equal(legacy.response.status, 200);
      const list = RouteDraftListSchema.parse(legacy.value);
      assert.equal(list.drafts.length, 100);
      assert.deepEqual(list.drafts[0], first.drafts[0]);
      assert.equal(list.googleMaps?.key, 'test-browser-key');
      assert.equal(list.roadRoutingEnabled, true);
      assert.equal(roadCalls, 0);
    });

    await context.test('searches effective names literally, preserves global counts and handles no matches', async () => {
      const search = (value: string) => catalogue(`?search=${encodeURIComponent(value)}&page=100`);
      assert.deepEqual((await search('  rOuTe 105  ')).drafts.map(({ id }) => id), [fixtureId(105)]);
      assert.deepEqual((await search('%_')).drafts.map(({ id }) => id), [fixtureId(106)]);
      assert.deepEqual((await search("CÀTANIA'S")).drafts.map(({ id }) => id), [fixtureId(107)]);
      assert.deepEqual((await search('Published')).drafts.map(({ id }) => id), [fixtureId(108)]);
      assert.deepEqual((await search('Original title')).drafts, []);
      assert.deepEqual(await search("' OR true --"), {
        drafts: [], pagination: { page: 1, pageSize: 10, total: 0, totalPages: 1 }, totalDrafts: 108,
      });
      assert.deepEqual((await search('Route 10')).pagination, { page: 1, pageSize: 10, total: 6, totalPages: 1 });
      assert.equal((await search('')).totalDrafts, 108);
    });

    await context.test('rejects unbounded, malformed, repeated and unknown query parameters', async () => {
      for (const query of [
        'page=0', 'page=-1', 'page=1.5', 'page=NaN', 'page=9007199254740992', 'page=1e2',
        'pageSize=0', 'pageSize=51', 'pageSize=-2', 'pageSize=2.5', 'pageSize=1e1',
        'page=1&page=2', 'pageSize=5&pageSize=10', 'search=a&search=b',
        `search=${'a'.repeat(121)}`, 'sort=name', 'limit=1000', 'page[unsafe]=1',
      ]) {
        const result = await request(`/routes/catalogue?${query}`);
        assert.equal(result.response.status, 400, query);
        assert.equal(z.object({ code: z.literal('INVALID_INPUT') }).parse(result.value).code, 'INVALID_INPUT');
      }
    });

    await context.test('a concurrent insert between count and page cannot change the read snapshot', async () => {
      let pending = true;
      const subscriber: EntitySubscriberInterface = {
        async afterQuery(event) {
          if (!pending || !event.success || !event.query.startsWith('SELECT count(*)::int AS "totalDrafts"')) return;
          pending = false;
          await insertDraft(109, 'New concurrent route', '2032-11-21T08:00:00.000Z');
        },
      };
      database.source.subscribers.push(subscriber);
      try {
        const before = await catalogue();
        assert.equal(pending, false, 'The competing write ran after count and before page loading');
        assert.equal(before.pagination.total, 108);
        assert.equal(before.totalDrafts, 108);
        assert.equal(before.drafts[0]?.id, fixtureId(108));
        assert.ok(before.drafts.every(({ id }) => id !== fixtureId(109)));
        const after = await catalogue();
        assert.equal(after.pagination.total, 109);
        assert.equal(after.totalDrafts, 109);
        assert.equal(after.drafts[0]?.id, fixtureId(109));
      } finally {
        const index = database.source.subscribers.indexOf(subscriber);
        if (index !== -1) database.source.subscribers.splice(index, 1);
      }
      assert.equal(roadCalls, 0);
    });
    await context.test('summaries read current route status rather than the original publication revision', async () => {
      for (const status of ['in_progress', 'returning', 'returned', 'closed', 'cancelled'] as const) {
        await database.source.query('UPDATE route_publication SET status=$2 WHERE id=$1', [fixtureId(108), status]);
        const result = await catalogue('?search=Published');
        assert.equal(result.drafts[0]?.status, status);
      }
      const legacy = await request('/routes');
      assert.equal(legacy.response.status, 200);
      const list = RouteDraftListSchema.parse(legacy.value);
      assert.equal(list.drafts.find(({ id }) => id === fixtureId(108))?.status, 'cancelled');
    });
  } finally {
    try {
      if (app) await app.close();
      if (database.source.isInitialized) await database.source.destroy();
      if (created) await control.query(`DROP SCHEMA "${schema}" CASCADE`);
    } finally {
      if (control.isInitialized) await control.destroy();
    }
  }
});
