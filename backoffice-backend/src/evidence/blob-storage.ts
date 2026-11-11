import { Readable } from 'node:stream';
import { ReadableStream as NodeReadableStream } from 'node:stream/web';
import { ConflictException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { del, get, head, put } from '@vercel/blob';
import { IdSchema } from '../domain/model';

export function usesPrivateBlob() {
  return process.env['BACKOFFICE_RUNTIME'] === 'vercel';
}

/** Database file IDs are also the storage keys, including for files restored from a backup. */
export function evidenceBlobPath(id: string) {
  return `files/${IdSchema.parse(id).toLowerCase()}`;
}

export async function writeEvidenceBlob(id: string, file: { bytes: Buffer; mime: string }) {
  await put(evidenceBlobPath(id), file.bytes, {
    access: 'private',
    contentType: file.mime,
    addRandomSuffix: false,
    allowOverwrite: false,
  });
}

export async function openEvidenceBlob(id: string, size: number) {
  const pathname = evidenceBlobPath(id);
  const blob = await get(pathname, { access: 'private', useCache: false }).catch(() => {
    throw new ServiceUnavailableException('Private file storage is unavailable');
  });
  if (blob?.statusCode !== 200) throw new NotFoundException('Stored file is missing; recovery is required');
  try {
    // Blob can send compressed bytes without Content-Length, in which case get().blob.size is zero.
    const storedSize = blob.headers.has('content-length') && !blob.headers.has('content-encoding')
      ? blob.blob.size
      : (await head(pathname).catch(() => {
        throw new ServiceUnavailableException('Private file storage metadata is unavailable');
      })).size;
    if (storedSize !== size) throw new ConflictException('Stored file is incomplete');
  } catch (error: unknown) {
    await blob.stream.cancel().catch(() => undefined);
    throw error;
  }
  const reader = blob.stream.getReader();
  let readBytes = 0;
  const stream = new NodeReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const chunk = await reader.read();
        if (!chunk.done) {
          readBytes += chunk.value.byteLength;
          if (readBytes > size) throw new ConflictException('Stored file size does not match its record');
          controller.enqueue(chunk.value);
          return;
        }
        if (readBytes !== size) throw new ConflictException('Stored file is incomplete');
        reader.releaseLock();
        controller.close();
      } catch (error: unknown) {
        await reader.cancel().catch(() => undefined);
        reader.releaseLock();
        throw error;
      }
    },
    async cancel() {
      try { await reader.cancel(); } finally { reader.releaseLock(); }
    },
  });
  return Readable.fromWeb(stream);
}

export async function discardEvidenceBlob(id: string) {
  await del(evidenceBlobPath(id));
}
