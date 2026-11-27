import assert from 'node:assert/strict';
import test from 'node:test';
import { z } from 'zod';
import { networkRequest } from '../src/shared/api/transport';
import { isOfflineBrowserPagePath } from '../src/shared/offline/navigation-cache';
import manifest from '../src/app/manifest';

void test('mounted Crew preserves exact staged evidence across command retries', async (t) => {
  const previous = process.env.NEXT_PUBLIC_CREW_BASE_PATH;
  process.env.NEXT_PUBLIC_CREW_BASE_PATH = '/crew';
  t.after(() => {
    if (previous === undefined) delete process.env.NEXT_PUBLIC_CREW_BASE_PATH;
    else process.env.NEXT_PUBLIC_CREW_BASE_PATH = previous;
  });

  const id = '08565396-8ab7-42f3-9b5a-cf2348fb0672';
  const uploadId = 'd722a792-2a42-4d54-8f79-43e33ee43c98';
  const expiresAt = 1800000000000;
  const path = `/visits/${id}/finish`;
  const endpoint = `/crew/api/crew${path}`;
  const uploadUrl = 'https://vercel.com/api/blob/?token=test';
  const raw = JSON.stringify({ requestId: id, photo: 'a'.repeat(4_000_000) });
  let failed = false;
  const requests: string[] = [];

  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.ok(init.signal instanceof AbortSignal);
    requests.push(url);
    const headers = new Headers(init.headers);
    if (url === uploadUrl) {
      assert.equal(init.method, 'PUT');
      assert.equal(init.credentials, 'omit');
      assert.equal(init.redirect, 'error');
      assert.equal(init.referrerPolicy, 'no-referrer');
      assert.equal(headers.get('X-Crew-Participant-Id'), null);
      assert.ok(init.body instanceof Blob);
      assert.equal(await init.body.text(), raw);
      if (!failed) {
        failed = true;
        throw new TypeError('Connection lost during upload');
      }
      return new Response(null, { status: 200 });
    }
    assert.equal(init.method, 'POST');
    assert.equal(headers.get('X-Crew-Participant-Id'), id);
    assert.equal(init.credentials, 'same-origin');
    if (url === `${endpoint}/upload`) {
      assert.equal(init.body, JSON.stringify({ size: Buffer.byteLength(raw) }));
      return Response.json({ uploadId, expiresAt, url: uploadUrl });
    }
    assert.equal(url, endpoint);
    assert.equal(init.body, JSON.stringify({ uploadId, expiresAt }));
    return Response.json({ ok: true });
  });

  const init = { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Crew-Participant-Id': id }, body: raw };
  const resultSchema = z.object({ ok: z.literal(true) });
  assert.deepEqual(await networkRequest(path, resultSchema, init), { ok: false, status: 0 });
  assert.deepEqual(await networkRequest(path, resultSchema, init), { ok: true, data: { ok: true } });
  assert.deepEqual(requests, [`${endpoint}/upload`, uploadUrl, `${endpoint}/upload`, uploadUrl, endpoint]);
  assert.equal(manifest().scope, '/crew/');
  assert.equal(manifest().start_url, '/crew/visits');
  assert.ok(manifest().icons?.every((icon) => icon.src.startsWith('/crew/icons/')));
  assert.equal(isOfflineBrowserPagePath('/crew/routes'), true);
  assert.equal(isOfflineBrowserPagePath('/routes'), false);
  assert.equal(isOfflineBrowserPagePath('/crew/api/crew/routes'), false);
});
