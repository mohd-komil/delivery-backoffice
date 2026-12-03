import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const memoryLimitBytes = 256 * 1024 * 1024;
const heapLimitMiB = 96;
const defaultDeadlineMs = 10_000;
const defaultWorker = path.join(__dirname, 'pdf-validator-worker' + path.extname(__filename));
const windowsLauncherName = 'pdf-validator.exe';
const developmentWorkerName = 'pdf-validator.cjs';

export class PdfValidationUnavailable extends Error {}

function runProcess(command: string, args: string[], env: NodeJS.ProcessEnv, deadlineMs: number, signal?: AbortSignal): Promise<number | null> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env, stdio: 'ignore', windowsHide: true });
    let stopped = false;
    let launchFailed = false;
    const stop = () => { stopped = true; child.kill('SIGKILL'); };
    const timer = setTimeout(stop, deadlineMs).unref();
    signal?.addEventListener('abort', stop, { once: true });
    if (signal?.aborted) stop();
    child.on('error', () => { launchFailed = true; });
    // Wait for the process to close before deleting its input or releasing the admission slot.
    child.once('close', (code) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
      if (launchFailed) reject(new PdfValidationUnavailable('The bounded PDF validator could not start'));
      else resolve(stopped ? null : code);
    });
  });
}

async function runWorker(worker: string, input: string, deadlineMs: number, signal?: AbortSignal): Promise<boolean> {
  if (process.platform === 'linux') {
    const env: NodeJS.ProcessEnv = { LANG: 'C' };
    if (path.extname(worker) === '.ts') {
      // JIT-less Node cannot strip TypeScript. In development, compile the trusted entry before
      // launching the bounded worker. Production already runs the compiled JavaScript entry.
      const { transpileModule, ModuleKind, ScriptTarget } = await import('typescript');
      const source = await readFile(worker, 'utf8');
      worker = path.join(path.dirname(input), developmentWorkerName);
      const compiled = transpileModule(source, { compilerOptions: { module: ModuleKind.CommonJS, target: ScriptTarget.ES2022 } });
      await writeFile(worker, compiled.outputText, { mode: 0o600, flag: 'wx', signal });
      env.NODE_PATH = path.dirname(path.dirname(require.resolve('pdf-lib/package.json')));
    }
    // JIT-less mode avoids V8's large writable code reservation inside the OS memory limit.
    const code = await runProcess('/usr/bin/prlimit', [
      '--data=' + memoryLimitBytes, '--core=0', '--cpu=8', '--', process.execPath,
      '--jitless', '--max-old-space-size=' + heapLimitMiB, '--max-semi-space-size=8', worker, input,
    ], env, deadlineMs, signal);
    return code === 0;
  }
  if (process.platform !== 'win32' || !process.env['SystemRoot']) {
    throw new PdfValidationUnavailable('A bounded PDF validator is unavailable on this host');
  }
  const start = performance.now();
  const windowsRoot = process.env['SystemRoot'];
  const env = { SystemRoot: windowsRoot, TEMP: tmpdir(), TMP: tmpdir() };
  const framework = process.arch === 'ia32' ? 'Framework' : 'Framework64';
  const compiler = path.join(windowsRoot, 'Microsoft.NET', framework, 'v4.0.30319', 'csc.exe');
  const launcher = path.join(path.dirname(input), windowsLauncherName);
  const compiled = await runProcess(compiler, ['/nologo', '/target:exe', '/out:' + launcher,
    path.resolve(__dirname, '../../scripts/pdf-validator-job.cs')], env, deadlineMs, signal);
  if (compiled === null) return false;
  if (compiled !== 0) throw new PdfValidationUnavailable('Windows PDF validation limits could not be prepared');
  const remainingMs = deadlineMs - (performance.now() - start);
  if (remainingMs <= 0 || signal?.aborted) return false;
  const code = await runProcess(launcher, [process.execPath, worker, input, String(memoryLimitBytes), String(heapLimitMiB)],
    env, remainingMs, signal);
  if (code === 2) throw new PdfValidationUnavailable('Windows PDF validation limits could not be applied');
  return code === 0;
}

async function unlinkTempFile(file: string): Promise<void> {
  await unlink(file).catch((error: unknown) => {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) console.error('PDF temporary file cleanup failed');
  });
}

export class PdfValidator {
  private active = false;

  constructor(
    private readonly maxBytes: number,
    private readonly worker = defaultWorker,
    private readonly deadlineMs = defaultDeadlineMs,
  ) {}

  async validate(bytes: Buffer, signal?: AbortSignal): Promise<boolean> {
    if (!bytes.length || bytes.length > this.maxBytes || signal?.aborted) return false;
    if (this.active) throw new PdfValidationUnavailable('PDF validation is busy. Try again shortly.');
    this.active = true;
    try {
      const directory = await mkdtemp(path.join(tmpdir(), 'delivery-pdf-'));
      const input = path.join(directory, 'input.pdf');
      try {
        await writeFile(input, bytes, { mode: 0o600, flag: 'wx', signal });
        return await runWorker(this.worker, input, this.deadlineMs, signal);
      } finally {
        await unlinkTempFile(input);
        if (process.platform === 'win32') await unlinkTempFile(path.join(directory, windowsLauncherName));
        if (process.platform === 'linux' && path.extname(this.worker) === '.ts') {
          await unlinkTempFile(path.join(directory, developmentWorkerName));
        }
        await rmdir(directory).catch(() => { console.error('PDF directory cleanup failed'); });
      }
    } finally {
      this.active = false;
    }
  }
}
