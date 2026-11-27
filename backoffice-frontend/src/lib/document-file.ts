export const maxDocumentBytes = 20 * 1024 * 1024;
export const maxPhotoBytes = 5 * 1024 * 1024;
const viewableTypes = new Set(['application/pdf', 'image/png', 'image/jpeg', 'text/plain']);

export function uploadByteLimit(kind: string): number {
  return kind === 'document' ? maxDocumentBytes : maxPhotoBytes;
}

export function isViewableDocument(mime: string): boolean {
  return viewableTypes.has(mime);
}

/** The private API validates content; the browser also bounds downloaded bytes and rendering types. */
export async function loadPrivateDocument(url: string, signal: AbortSignal): Promise<Blob> {
  const response = await fetch(url, { credentials: 'include', cache: 'no-store', redirect: 'error', signal });
  if (!response.ok) throw new Error('Document unavailable');
  const mime = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
  if (!mime || !isViewableDocument(mime)) throw new Error('Unsupported document');
  const length = Number(response.headers.get('content-length'));
  if (length > maxDocumentBytes) throw new Error('Document is too large');
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Document unavailable');
  const chunks: ArrayBuffer[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      bytes += next.value.byteLength;
      if (bytes > maxDocumentBytes) { await reader.cancel(); throw new Error('Document is too large'); }
      chunks.push(next.value.slice().buffer);
    }
  } finally { reader.releaseLock(); }
  if (!bytes) throw new Error('Empty document');
  return new Blob(chunks, { type: mime });
}
