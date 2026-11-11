import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { Response } from 'express';

export async function sendPrivateDownload(response: Response<unknown>, result: { file: { name: string; mime: string }; stream: Readable }) {
  response.setHeader('Content-Type', result.file.mime);
  response.setHeader('Content-Disposition', "attachment; filename*=UTF-8''" + encodeURIComponent(result.file.name));
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Cache-Control', 'no-store');
  // A disconnected client must also close the underlying file or Blob stream.
  await pipeline(result.stream, response).catch((error: unknown) => {
    if (!response.destroyed) throw error;
  });
}
