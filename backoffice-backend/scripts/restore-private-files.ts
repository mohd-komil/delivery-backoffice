import 'dotenv/config';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { buffer } from 'node:stream/consumers';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { IdSchema } from '../src/domain/model';
import { evidenceBlobPath, openEvidenceBlob, writeEvidenceBlob } from '../src/evidence/blob-storage';
import { MAX_FILE_BYTES } from '../src/evidence/files';

const run = promisify(execFile);
const Sha256 = z.string().regex(/^[0-9a-f]{64}$/i).transform((hash) => hash.toLowerCase());
const Manifest = z.object({
  formatVersion: z.literal(1),
  privateFiles: z.number().int().nonnegative(),
  readyFiles: z.number().int().nonnegative(),
  databaseObjectsIncludeRolePasswords: z.literal(false),
  archives: z.object({ 'app-data.tar': z.object({ size: z.number().int().positive(), sha256: Sha256 }) }),
});
const Entry = z.object({ name: IdSchema, size: z.number().int().positive().max(MAX_FILE_BYTES), sha256: Sha256 }).strict();
const Inventory = z.array(Entry);
type Entry = z.infer<typeof Entry>;

class RestoreError extends Error {}

async function archiveHash(archive: string) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(archive)) {
    const bytes: unknown = chunk;
    if (!Buffer.isBuffer(bytes)) throw new RestoreError('Archive stream returned invalid bytes.');
    hash.update(bytes);
  }
  return hash.digest('hex');
}

async function readJson(path: string): Promise<unknown> {
  return JSON.parse(await readFile(path, 'utf8').then((value) => value.replace(/^\uFEFF/, '')));
}

function matches(bytes: Buffer, entry: Entry) {
  return bytes.length === entry.size && createHash('sha256').update(bytes).digest('hex') === entry.sha256;
}

async function archivedFile(archive: string, entry: Entry) {
  const { stdout } = await run('tar', ['-xOf', archive, evidenceBlobPath(entry.name)], {
    encoding: 'buffer',
    maxBuffer: MAX_FILE_BYTES,
    windowsHide: true,
  });
  if (!matches(stdout, entry)) throw new RestoreError('A private file does not match its archived size and digest.');
  return stdout;
}

async function cloudFileMatches(entry: Entry) {
  try {
    const bytes = await buffer(await openEvidenceBlob(entry.name, entry.size));
    if (!matches(bytes, entry)) throw new RestoreError('An existing cloud file does not match the archive.');
    return true;
  } catch (error: unknown) {
    if (error instanceof NotFoundException) return false;
    throw error;
  }
}

async function verifyNewUpload(entry: Entry) {
  for (const wait of [0, 250, 1000, 2000]) {
    if (wait > 0) await delay(wait);
    if (await cloudFileMatches(entry)) return;
  }
  throw new RestoreError('A file was unavailable during the upload readback.');
}

async function main() {
  const [location, flag, ...unexpected] = process.argv.slice(2);
  if (!location || location.startsWith('-') || (flag !== undefined && flag !== '--apply') || unexpected.length) {
    throw new RestoreError('Usage: npx tsx scripts/restore-private-files.ts <verified backup directory> [--apply]');
  }
  const directory = resolve(location);
  const archive = join(directory, 'app-data.tar');
  const manifest = Manifest.parse(await readJson(join(directory, 'manifest.json')));
  const inventory = Inventory.parse(await readJson(join(directory, 'app-data-inventory.json')));
  const members = new Set(inventory.map((entry) => evidenceBlobPath(entry.name)));
  if (members.size !== inventory.length || members.size !== manifest.privateFiles || manifest.readyFiles > members.size) {
    throw new RestoreError('Private file inventory and manifest counts disagree.');
  }
  const expected = manifest.archives['app-data.tar'];
  if ((await stat(archive)).size !== expected.size || await archiveHash(archive) !== expected.sha256) {
    throw new RestoreError('The private file archive does not match the verified manifest.');
  }
  const { stdout } = await run('tar', ['-tf', archive], { encoding: 'utf8', windowsHide: true });
  const archivedMembers = stdout.trimEnd().split(/\r?\n/).filter((entry) => entry !== 'files/');
  if (archivedMembers.length !== members.size || new Set(archivedMembers).size !== members.size ||
    archivedMembers.some((entry) => !members.has(entry))) {
    throw new RestoreError('The private file archive contains unexpected or missing paths.');
  }
  for (const entry of inventory) await archivedFile(archive, entry);
  console.log(`Verified ${inventory.length} private files by size and SHA-256 (${manifest.readyFiles} ready records in the manifest).`);
  if (flag !== '--apply') return;

  if (!process.env['BLOB_READ_WRITE_TOKEN'] && !(process.env['BLOB_STORE_ID'] && process.env['VERCEL_OIDC_TOKEN'])) {
    throw new RestoreError('Apply requires private Blob credentials in the server environment.');
  }
  let uploaded = 0;
  for (const entry of inventory) {
    if (await cloudFileMatches(entry)) continue;
    // The guarded API serves the actual media type stored in the restored file record.
    await writeEvidenceBlob(entry.name, { bytes: await archivedFile(archive, entry), mime: 'application/octet-stream' });
    await verifyNewUpload(entry);
    uploaded++;
  }
  console.log(`Verified ${inventory.length} private files in Blob, including ${uploaded} new uploads.`);
}

void main().catch((error: unknown) => {
  console.error(error instanceof RestoreError ? error.message : 'Private file restore failed. Check the backup inputs and private Blob connection.');
  process.exitCode = 1;
});
