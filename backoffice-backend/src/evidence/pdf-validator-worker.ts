import { readFile } from 'node:fs/promises';
import { PDFDocument } from 'pdf-lib';

async function validate() {
  const input = process.argv[2];
  if (!input) return false;
  const document = await PDFDocument.load(await readFile(input), {
    ignoreEncryption: false,
    throwOnInvalidObject: true,
  });
  const pages = document.getPageCount();
  return pages >= 1 && pages <= 500;
}

void validate().then(
  (valid) => { process.exitCode = valid ? 0 : 1; },
  () => { process.exitCode = 1; },
);
