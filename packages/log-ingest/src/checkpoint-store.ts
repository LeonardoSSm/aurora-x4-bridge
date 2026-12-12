// The only module of this package that writes to disk. It writes exclusively inside the state
// directory given by the caller, which is refused when it lies inside a repository or overlaps the
// directory of the log being read, compared by physical path (symlinks and junctions resolved).
// See docs/adr/0008-ingestao-incremental-de-logs.md.
import { createHash, randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { copyFile, mkdir, open, readFile, realpath, rename, stat, unlink } from 'node:fs/promises';
import { hostname } from 'node:os';
import path from 'node:path';
import type { LogCheckpointFile, TailCheckpoint } from '@aurora-x4/contracts';
import { parseCheckpointFile, sealCheckpoint } from './checkpoint.js';
import { LogIngestError } from './errors.js';

const NAME = /^[A-Za-z0-9._-]{1,64}$/;
const STALE_UNREADABLE_LOCK_MS = 60_000;

export interface StoreOptions {
  /** Path of the log this store tracks; the state directory must not overlap its directory. */
  logPath?: string;
  /** Rotation candidates that will be read; none may lie inside the state directory. */
  rotatedPaths?: readonly string[];
  /** Test hooks to simulate a crash between steps of an atomic commit. */
  faults?: { afterTempWrite?: () => void };
}

interface LockInfo {
  pid: number;
  hostname: string;
  token: string;
  acquiredAt: string;
}

const errno = (e: unknown): string | undefined => (e as NodeJS.ErrnoException).code;
const digest = (text: string): string => createHash('sha256').update(text).digest('hex');
const key = (p: string): string => (process.platform === 'win32' ? p.toLowerCase() : p);

/** True when `child` is `parent` or below it. Segment-aware: a name like `..state` is inside. */
export function isInsidePath(child: string, parent: string): boolean {
  const rel = path.relative(key(parent), key(child));
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

/**
 * Physical path: the real path (symlinks and junctions resolved) of the nearest existing ancestor,
 * followed by the segments that do not exist yet.
 */
export async function physicalPath(p: string): Promise<string> {
  let current = path.resolve(p);
  const rest: string[] = [];
  for (;;) {
    try {
      return path.join(await realpath(current), ...rest.reverse());
    } catch (e) {
      if (errno(e) !== 'ENOENT' && errno(e) !== 'ENOTDIR') throw e;
      const parent = path.dirname(current);
      if (parent === current) return path.resolve(p);
      rest.push(path.basename(current));
      current = parent;
    }
  }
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

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return errno(e) === 'EPERM';
  }
}

/**
 * Persists one checkpoint file per logical log. A commit writes a temporary file, flushes it to disk
 * and renames it over the previous checkpoint, so a crash leaves either the old or the new checkpoint,
 * never a mix. Loading never repairs: a damaged file is reported as CHECKPOINT_CORRUPT.
 *
 * Concurrency: `acquireLock()` makes this process the single writer (lock file created exclusively).
 * Independently, every commit checks that the checkpoint on disk is byte-for-byte the one this store
 * loaded; otherwise it fails with CHECKPOINT_CONFLICT and writes nothing.
 */
export class FileCheckpointStore {
  readonly file: string;
  readonly lockFile: string;
  readonly #dir: string;
  readonly #logicalName: string;
  readonly #faults: StoreOptions['faults'];
  /** Digest of the checkpoint text as loaded (null: no file); undefined until load() ran. */
  #expected: string | null | undefined;
  #revision = 0;

  private constructor(dir: string, logicalName: string, faults: StoreOptions['faults']) {
    this.#dir = dir;
    this.#logicalName = logicalName;
    this.#faults = faults;
    this.file = path.join(dir, `${logicalName}.checkpoint.json`);
    this.lockFile = path.join(dir, `${logicalName}.lock`);
  }

  static async open(stateDir: string, logicalName: string, options: StoreOptions = {}): Promise<FileCheckpointStore> {
    if (!path.isAbsolute(stateDir)) throw new LogIngestError('STATE_DIR_REFUSED', 'O diretório de estado deve ser um caminho absoluto.');
    if (!NAME.test(logicalName)) throw new LogIngestError('INVALID_OPTION', 'logicalName aceita apenas letras, dígitos, ".", "_" e "-" (até 64).');
    const dir = path.resolve(stateDir);
    // Checked on the lexical and on the physical path: an alias (symlink, junction) must not get around
    // either rule. Everything is checked before creating anything: a refused directory is not left behind.
    const realDir = await physicalPath(dir);
    if (options.logPath !== undefined) {
      const logDir = path.dirname(path.resolve(options.logPath));
      const realLogDir = await physicalPath(logDir);
      for (const [a, b] of [
        [dir, logDir],
        [realDir, realLogDir],
      ] as const) {
        if (isInsidePath(a, b) || isInsidePath(b, a)) {
          throw new LogIngestError('STATE_DIR_REFUSED', 'O diretório de estado não pode ficar dentro da pasta do log nem contê-la (caminho físico comparado).');
        }
      }
    }
    for (const r of options.rotatedPaths ?? []) {
      const lexical = path.resolve(r);
      if (isInsidePath(lexical, dir) || isInsidePath(await physicalPath(lexical), realDir)) {
        throw new LogIngestError('STATE_DIR_REFUSED', 'Um caminho de rotação não pode ficar dentro do diretório de estado.');
      }
    }
    if ((await enclosingRepository(dir)) !== null || (await enclosingRepository(realDir)) !== null) {
      throw new LogIngestError('STATE_DIR_REFUSED', 'O diretório de estado não pode ficar dentro de um repositório Git (checkpoint é local, fora do repositório).');
    }
    await mkdir(dir, { recursive: true });
    return new FileCheckpointStore(dir, logicalName, options.faults);
  }

  async #currentDigest(): Promise<string | null> {
    try {
      return digest(await readFile(this.file, 'utf8'));
    } catch (e) {
      if (errno(e) === 'ENOENT') return null;
      throw e;
    }
  }

  /** null when no checkpoint exists yet. Remembers what was loaded for the conflict check of commit(). */
  async load(): Promise<LogCheckpointFile | null> {
    let text: string;
    try {
      text = await readFile(this.file, 'utf8');
    } catch (e) {
      if (errno(e) === 'ENOENT') {
        this.#expected = null;
        this.#revision = 0;
        return null;
      }
      throw e;
    }
    this.#expected = digest(text);
    this.#revision = 0;
    const parsed = parseCheckpointFile(text);
    if (!parsed.ok) throw new LogIngestError('CHECKPOINT_CORRUPT', `Checkpoint inválido: ${parsed.errors.join('; ')}`, { file: path.basename(this.file) });
    if (parsed.file.tail.logicalName !== this.#logicalName) {
      throw new LogIngestError('CHECKPOINT_MISMATCH', 'O checkpoint pertence a outro log.', { file: path.basename(this.file) });
    }
    this.#revision = parsed.file.revision;
    return parsed.file;
  }

  async commit(tail: TailCheckpoint, consumer: unknown, committedAt: string = new Date().toISOString()): Promise<LogCheckpointFile> {
    if (this.#expected === undefined) throw new LogIngestError('INVALID_OPTION', 'commit() exige um load() antes (detecção de escritor concorrente).');
    const conflict = async (): Promise<void> => {
      if ((await this.#currentDigest()) !== this.#expected) {
        throw new LogIngestError('CHECKPOINT_CONFLICT', 'O checkpoint mudou no disco desde a leitura: outro coletor escreveu nele. Nada foi gravado.', { file: path.basename(this.file) });
      }
    };
    await conflict();
    const sealed = sealCheckpoint(tail, consumer, committedAt, this.#revision + 1);
    const text = `${JSON.stringify(sealed, null, 2)}\n`;
    const tmp = path.join(this.#dir, `.${path.basename(this.file)}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`);
    const fh = await open(tmp, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY);
    try {
      await fh.writeFile(text, 'utf8');
      await fh.sync();
    } finally {
      await fh.close();
    }
    this.#faults?.afterTempWrite?.();
    // Checked again right before the rename to keep the window small. Without the lock a race between
    // this check and the rename remains possible: the lock is the guarantee, this check the detector.
    await conflict();
    await rename(tmp, this.file);
    this.#expected = digest(text);
    this.#revision = sealed.revision;
    return sealed;
  }

  /**
   * Copies a corrupt checkpoint aside (kept for audit, never deleted) right before a commit replaces it.
   * Only used on the caller's explicit decision.
   */
  async preserveCorrupt(now: Date = new Date()): Promise<string> {
    const target = `${this.file}.corrupt-${now.toISOString().replace(/[:.]/g, '-')}-${randomBytes(3).toString('hex')}`;
    await copyFile(this.file, target, constants.COPYFILE_EXCL);
    return target;
  }

  async #readLock(): Promise<{ info: LockInfo | null; ageMs: number }> {
    const st = await stat(this.lockFile);
    let info: LockInfo | null = null;
    try {
      const v = JSON.parse(await readFile(this.lockFile, 'utf8')) as Partial<LockInfo>;
      if (Number.isSafeInteger(v.pid) && typeof v.hostname === 'string' && typeof v.token === 'string') info = v as LockInfo;
    } catch {
      info = null;
    }
    return { info, ageMs: Date.now() - st.mtimeMs };
  }

  /**
   * Makes this process the single writer of the checkpoint. A lock held by a live process (or by another
   * computer, which cannot be checked) is refused with CHECKPOINT_LOCKED. A lock whose process is dead
   * on this computer is reported as stale and broken only with `breakStale` (moved aside, never
   * deleted). Returns the release function.
   */
  async acquireLock(o: { breakStale?: boolean } = {}): Promise<() => Promise<void>> {
    const token = randomBytes(12).toString('hex');
    const body = JSON.stringify({ pid: process.pid, hostname: hostname(), token, acquiredAt: new Date().toISOString() } satisfies LockInfo);
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const fh = await open(this.lockFile, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY);
        try {
          await fh.writeFile(body, 'utf8');
          await fh.sync();
        } finally {
          await fh.close();
        }
        return () => this.#release(token);
      } catch (e) {
        if (errno(e) !== 'EEXIST') throw e;
      }
      const { info, ageMs } = await this.#readLock();
      const sameHost = info !== null && info.hostname === hostname();
      const stale = info === null ? ageMs > STALE_UNREADABLE_LOCK_MS : sameHost && !pidAlive(info.pid);
      if (stale && o.breakStale === true && attempt === 0) {
        await rename(this.lockFile, `${this.lockFile}.stale-${new Date().toISOString().replace(/[:.]/g, '-')}-${randomBytes(3).toString('hex')}`);
        continue;
      }
      throw new LogIngestError(
        'CHECKPOINT_LOCKED',
        stale
          ? 'Lock de outro coletor abandonado (processo inexistente neste computador). Quebre-o só por decisão explícita.'
          : 'Outro coletor está usando este checkpoint (lock ativo). Nada foi lido.',
        { stale, sameHost, pid: info?.pid ?? null, acquiredAt: info?.acquiredAt ?? null },
      );
    }
    throw new LogIngestError('CHECKPOINT_LOCKED', 'Não foi possível obter o lock do checkpoint.', { stale: false });
  }

  async #release(token: string): Promise<void> {
    try {
      const { info } = await this.#readLock();
      if (info?.token === token) await unlink(this.lockFile);
    } catch (e) {
      if (errno(e) !== 'ENOENT') throw e;
    }
  }
}
