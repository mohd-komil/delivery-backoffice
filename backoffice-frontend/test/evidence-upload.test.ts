import assert from 'node:assert/strict';
import test from 'node:test';

// Load the production transport under the same public API setting as the Vercel build.
const previousApiUrl = process.env.NEXT_PUBLIC_API_URL;
process.env.NEXT_PUBLIC_API_URL = '/api';
const { evidenceUploadBody } = await import('../src/lib/evidence-upload');
if (previousApiUrl === undefined) delete process.env.NEXT_PUBLIC_API_URL;
else process.env.NEXT_PUBLIC_API_URL = previousApiUrl;

const deliveryId = '11111111-1111-4111-8111-111111111111';
const uploadId = '22222222-2222-4222-8222-222222222222';
const expiresAt = 1_800_000_000_000;
const signedUrl = 'https://vercel.com/api/blob/?test-signature=1';
const largePayload = { name: 'drawing.pdf', base64: 'A'.repeat(4_000_000) };

void test('keeps a small cloud document inline', async ({ mock }) => {
  const fetchMock = mock.method(globalThis, 'fetch', async () => new Response(null, { status: 204 }));
  const input = { name: 'drawing.pdf', base64: 'QUJD' };

  assert.equal(await evidenceUploadBody(deliveryId, input), input);
  assert.equal(fetchMock.mock.callCount(), 0);
});

void test('stages a large document privately and returns its reference for the final mutation', async ({ mock }) => {
  const fetchMock = mock.method(globalThis, 'fetch', async (url: string | URL | Request, options?: RequestInit) => {
    if (url === signedUrl) return new Response(null, { status: 204 });
    assert.equal(url, `/api/deliveries/${deliveryId}/files/upload`);
    assert.equal(options?.method, 'POST');
    assert.equal(options?.credentials, 'include');
    assert.equal(options?.body, JSON.stringify({ size: Buffer.byteLength(JSON.stringify(largePayload)) }));
    return Response.json({ uploadId, expiresAt, url: signedUrl });
  });

  assert.deepEqual(await evidenceUploadBody(deliveryId, largePayload), { uploadId, expiresAt });
  assert.equal(fetchMock.mock.callCount(), 2);
  const [url, options] = fetchMock.mock.calls[1]?.arguments ?? [];
  assert.equal(url, signedUrl);
  assert.equal(options?.method, 'PUT');
  assert.equal(options?.credentials, 'omit');
  assert.equal(options?.redirect, 'error');
  assert.equal(options?.referrerPolicy, 'no-referrer');
  assert.ok(options?.body instanceof Blob);
  assert.equal(await options.body.text(), JSON.stringify(largePayload));
});

void test('rejects a signed upload response for an unexpected destination', async ({ mock }) => {
  const fetchMock = mock.method(globalThis, 'fetch', async () => Response.json({
    uploadId, expiresAt, url: 'https://vercel.com.example.test/api/blob/?test-signature=1',
  }));

  await assert.rejects(evidenceUploadBody(deliveryId, largePayload), /unexpected response/i);
  assert.equal(fetchMock.mock.callCount(), 1);
});
