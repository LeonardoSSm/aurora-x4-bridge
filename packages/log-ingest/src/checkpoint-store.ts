// The only module of this package that writes to disk. It writes exclusively inside the state
// directory given by the caller, which is refused when it lies inside a repository or overlaps the
// directory of the log being read. See docs/adr/0008-ingestao-incremental-de-logs.md.
import { randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { mkdir, open, readFile, rename, stat } from 'node:fs/promises';
import path from 'node:path';
import type { LogCheckpointFile, TailCheckpoint } from '@aurora-x4/contracts';
import { parseCheckpointFile, sealCheckpoint } from './checkpoint.js';
import { LogIngestError } from './errors.js';

const NAME = /^[A-Za-z0-9._-]{1,64}$/;

export interface StoreOptions {
  /** Path of the log this store tracks; the state directory must not overlap its directory. */
  logPath?: string;
  /** Test hooks to simulate a crash between steps of an atomic commit. */
  faults?: { afterTempWrite?: () => void };
}

function inside(child: string, parent: string): boolean {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

async function exists(p: string): Promise<boolean> {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
}

/** Nearest ancestor (or the directory itself) that holds a `.git` entry, if any. */
async function enclosingRepository(dir: string): Promise<string | null> {
  let current = dir;
  for (;;) {
    if (await exists(path.join(current, '.git'))) return current;
    const parent = path.dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

/**
 * Persists one checkpoint file per logical log. A commit writes a temporary file, flushes it to disk
 * and renames it over the previous checkpoint, so a crash leaves either the old or the new checkpoint,
 * never a mix. Loading never repairs: a damaged file is reported as CHECKPOINT_CORRUPT.
 */
export class FileCheckpointStore {
  readonly file: string;
  readonly #dir: string;
  readonly #logicalName: string;
  readonly #faults: StoreOptions['faults'];

  private constructor(dir: string, logicalName: string, faults: StoreOptions['faults']) {
    this.#dir = dir;
    this.#logicalName = logicalName;
    this.#faults = faults;
    this.file = path.join(dir, `${logicalName}.checkpoint.json`);
  }

  static async open(stateDir: string, logicalName: string, options: StoreOptions = {}): Promise<FileCheckpointStore> {
    if (!path.isAbsolute(stateDir)) throw new LogIngestError('STATE_DIR_REFUSED', 'O diretório de estado deve ser um caminho absoluto.');
    if (!NAME.test(logicalName)) throw new LogIngestError('INVALID_OPTION', 'logicalName aceita apenas letras, dígitos, ".", "_" e "-" (até 64).');
    const dir = path.resolve(stateDir);
    if (options.logPath !== undefined) {
      const logDir = path.dirname(path.resolve(options.logPath));
      if (inside(dir, logDir) || inside(logDir, dir)) {
        throw new LogIngestError('STATE_DIR_REFUSED', 'O diretório de estado não pode ficar dentro da pasta do log nem contê-la.');
      }
    }
    // Checked before creating anything: a refused directory must not be left behind.
    const repo = await enclosingRepository(dir);
    if (repo !== null) throw new LogIngestError('STATE_DIR_REFUSED', 'O diretório de estado não pode ficar dentro de um repositório Git (checkpoint é local, fora do repositório).');
    await mkdir(dir, { recursive: true });
    return new FileCheckpointStore(dir, logicalName, options.faults);
  }

  /** null when no checkpoint exists yet. */
  async load(): Promise<LogCheckpointFile | null> {
    let text: string;
    try {
      text = await readFile(this.file, 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw e;
    }
    const parsed = parseCheckpointFile(text);
    if (!parsed.ok) throw new LogIngestError('CHECKPOINT_CORRUPT', `Checkpoint inválido: ${parsed.errors.join('; ')}`, { file: path.basename(this.file) });
    if (parsed.file.tail.logicalName !== this.#logicalName) {
      throw new LogIngestError('CHECKPOINT_MISMATCH', 'O checkpoint pertence a outro log.', { file: path.basename(this.file) });
    }
    return parsed.file;
  }

  async commit(tail: TailCheckpoint, consumer: unknown, committedAt: string = new Date().toISOString()): Promise<LogCheckpointFile> {
    const sealed = sealCheckpoint(tail, consumer, committedAt);
    const tmp = path.join(this.#dir, `.${path.basename(this.file)}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`);
    const fh = await open(tmp, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY);
    try {
      await fh.writeFile(`${JSON.stringify(sealed, null, 2)}\n`, 'utf8');
      await fh.sync();
    } finally {
      await fh.close();
    }
    this.#faults?.afterTempWrite?.();
    await rename(tmp, this.file);
    return sealed;
  }

  /**
   * Moves a corrupt checkpoint aside (kept for audit, never deleted) so consumption can restart.
   * Only called on the caller's explicit decision.
   */
  async quarantineCorrupt(now: Date = new Date()): Promise<string> {
    const target = `${this.file}.corrupt-${now.toISOString().replace(/[:.]/g, '-')}`;
    await rename(this.file, target);
    return target;
  }
}
