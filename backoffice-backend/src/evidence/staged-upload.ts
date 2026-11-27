import { randomUUID } from 'node:crypto';
import { BadRequestException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { get, head, issueSignedToken, presignUrl } from '@vercel/blob';
import { z } from 'zod';
import { CREW_FINISH_JSON_MAX_BYTES } from '../crew/contracts';
import { IdSchema } from '../domain/model';
import { usesPrivateBlob } from './blob-storage';
import { DOCUMENT_UPLOAD_JSON_MAX_BYTES } from './files';

export const StagedUploadRequest = z.strictObject({ size: z.number().int().positive() });
export const StagedUploadReference = z.strictObject({ uploadId: IdSchema, expiresAt: z.number().int().positive() });
export const StagedUploadResponse = StagedUploadReference.extend({ url: z.url() });
const UPLOAD_WINDOW_MS = 15 * 60 * 1000;
const CONTENT_TYPE = 'application/json';
type UploadScope = { action: 'delivery-file' | 'crew-issue' | 'crew-finish'; actorId: string; resourceId: string };
type AuthorizeUpload = () => Promise<unknown>;

function limit(scope: UploadScope) {
  if (scope.action === 'delivery-file') return DOCUMENT_UPLOAD_JSON_MAX_BYTES;
  return scope.action === 'crew-finish' ? CREW_FINISH_JSON_MAX_BYTES : 8 * 1024 * 1024;
}

function isJson(contentType: unknown) {
  return typeof contentType === 'string' && contentType.split(';', 1)[0]?.trim().toLowerCase() === CONTENT_TYPE;
}

function blobPath(scope: UploadScope, { uploadId, expiresAt }: z.infer<typeof StagedUploadReference>) {
  const actorId = IdSchema.parse(scope.actorId).toLowerCase();
  const resourceId = IdSchema.parse(scope.resourceId).toLowerCase();
  return `staging/${scope.action}/${actorId}/${resourceId}/${expiresAt}-${uploadId.toLowerCase()}.json`;
}

export async function prepareStagedUpload(scope: UploadScope, input: unknown, authorize: AuthorizeUpload) {
  if (!usesPrivateBlob()) throw new NotFoundException('Direct file transport is enabled');
  const { size } = StagedUploadRequest.parse(input);
  if (size > limit(scope)) throw new BadRequestException('Upload exceeds the allowed size');
  await authorize();
  const reference = { uploadId: randomUUID(), expiresAt: Date.now() + UPLOAD_WINDOW_MS };
  const pathname = blobPath(scope, reference);
  const restrictions = { pathname, allowedContentTypes: [CONTENT_TYPE], maximumSizeInBytes: size };
  try {
    const token = await issueSignedToken({ ...restrictions, validUntil: reference.expiresAt, operations: ['put'] });
    const { presignedUrl } = await presignUrl(token, {
      ...restrictions,
      operation: 'put',
      access: 'private',
      allowOverwrite: false,
      addRandomSuffix: false,
      ttlDays: 1,
    });
    return { ...reference, url: presignedUrl };
  } catch (error: unknown) {
    throw new ServiceUnavailableException('Private upload is unavailable. Try again.', { cause: error });
  }
}

export async function readUploadPayload(scope: UploadScope, input: unknown, authorize: AuthorizeUpload): Promise<unknown> {
  const reference = StagedUploadReference.safeParse(input);
  if (!reference.success) return input;
  const now = Date.now();
  if (!usesPrivateBlob() || reference.data.expiresAt <= now || reference.data.expiresAt > now + UPLOAD_WINDOW_MS) {
    throw new BadRequestException('Upload expired. Retry the upload.');
  }
  await authorize();
  const pathname = blobPath(scope, reference.data);
  const blob = await get(pathname, { access: 'private', useCache: false }).catch((error: unknown) => {
    throw new ServiceUnavailableException('Private upload is unavailable. Try again.', { cause: error });
  });
  if (blob?.statusCode !== 200) throw new BadRequestException('Upload is missing. Retry the upload.');
  const maximum = limit(scope);
  let storedSize = blob.blob.size;
  try {
    if (blob.blob.pathname !== pathname || !isJson(blob.blob.contentType)) throw new BadRequestException('Invalid uploaded payload');
    const encoded = blob.headers.has('content-encoding');
    if (encoded || !blob.headers.has('content-length') || !Number.isSafeInteger(storedSize) || storedSize < 1) {
      // Blob can gzip JSON and omit Content-Length. Metadata describes the stored, decoded bytes.
      const metadata = await head(pathname).catch((error: unknown) => {
        throw new ServiceUnavailableException('Private upload metadata is unavailable. Try again.', { cause: error });
      });
      // Content coding can change the ETag of a representation. Compare validators for the same representation.
      const getTag = blob.blob.etag.replace(/^W\//, '');
      const storedTag = typeof metadata.etag === 'string' ? metadata.etag.replace(/^W\//, '') : '';
      if (metadata.pathname !== pathname || !isJson(metadata.contentType) ||
          (!encoded && getTag && storedTag && getTag !== storedTag)) {
        throw new BadRequestException('Invalid uploaded payload metadata');
      }
      storedSize = metadata.size;
    }
    if (!Number.isSafeInteger(storedSize) || storedSize < 1 || storedSize > maximum) {
      throw new BadRequestException('Invalid uploaded payload size');
    }
  } catch (error: unknown) {
    await blob.stream.cancel().catch(() => undefined);
    throw error;
  }
  const reader = blob.stream.getReader();
  const bytes = Buffer.alloc(storedSize);
  let size = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      const next = size + chunk.value.byteLength;
      if (next > bytes.length) {
        await reader.cancel().catch(() => undefined);
        throw new BadRequestException('Invalid uploaded payload size');
      }
      bytes.set(chunk.value, size);
      size = next;
    }
    if (size !== bytes.length) throw new BadRequestException('Uploaded payload is incomplete');
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    const payload: unknown = JSON.parse(text);
    // Keep the immutable bundle through the reference's retry window. Blob TTL removes it later.
    return payload;
  } catch (error: unknown) {
    if (error instanceof BadRequestException) throw error;
    if (error instanceof SyntaxError || error instanceof TypeError) throw new BadRequestException('Invalid uploaded JSON');
    throw new ServiceUnavailableException('Private upload is unavailable. Try again.');
  } finally {
    reader.releaseLock();
  }
}
