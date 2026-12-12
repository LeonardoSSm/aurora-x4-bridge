import { createHash } from 'node:crypto';
import { open, stat, type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { setImmediate as yieldToEventLoop } from 'node:timers/promises';
import { StringDecoder } from 'node:string_decoder';
import { createGunzip } from 'node:zlib';
import { SaxesParser } from 'saxes';
import { SNAPSHOT_SCHEMA_VERSION, type Snapshot } from '@aurora-x4/contracts';
import { authorizeSavePath } from './authorize.js';
import { SaveReadError, isSaveReadError } from './errors.js';
import { SaveExtractor } from './extractor.js';
import { FD_FIELDS, PATH_FIELDS, diffIdentity, identityOf, type FileIdentity } from './stability.js';
import { TokenGuard } from './token-guard.js';

export const READER_NAME = '@aurora-x4/save-reader';
export const READER_VERSION = '0.2.0';

const MiB = 1024 * 1024;

export type ReadPhase = 'read' | 'parse';

export interface ReadOptions {
  /** If non-empty, the save must be inside one of these directories. */
  allowedRoots?: readonly string[];
  /**
   * Max size of the file on disk. Default 512 MiB. The raw file is held in memory while it is
   * parsed (a real 9.00 save measured 64–68 MB), so this also bounds that buffer.
   */
  maxFileBytes?: number;
  /** Max decompressed XML size. Default 4 GiB (a real 9.00 save measured 558 MB). */
  maxUncompressedBytes?: number;
  /** Wall-clock budget for the whole read. Default 300 s. */
  timeoutMs?: number;
  /** Max XML element depth. Default 512. */
  maxDepth?: number;
  /** Max characters in one XML token (tag with attributes, or text node). Default 1 Mi. */
  maxTokenChars?: number;
  /** Max player ships kept in memory. Default 100 000. */
  maxShips?: number;
  /** Max <patch> entries kept from info/patches. Default 10 000. */
  maxExtensions?: number;
  /** Max player-owned components remembered for trade attribution. Default 1 000 000. */
  maxPlayerAssets?: number;
  /** Max player stations. Default 10 000. */
  maxStations?: number;
  /** Max distinct module groups / plan macros per station. Default 10 000. */
  maxStationModules?: number;
  /** Max trade entries retained from the economy log. Default 200 000. */
  maxTrades?: number;
  /** Max money entries processed from the economy log. Default 1 000 000. */
  maxMoneyEntries?: number;
  /**
   * Refuse (SAVE_UNSTABLE) a file modified less than this many ms ago: the game may still be
   * writing it. Default 0 (the CLI uses 2000).
   */
  minStableMs?: number;
  /** Include the full trade list in `economy.trades`. Default false. */
  includeTrades?: boolean;
  /** Include every money-log entry in `economy.moneyEntries`. Default false. */
  includeMoneyEntries?: boolean;
  /** Called after each chunk of file bytes is read from disk (the read waits for the promise). */
  onProgress?: (bytesRead: number) => void | Promise<void>;
  /** Called when a phase starts: 'read' (file open) and 'parse' (file already closed). */
  onPhase?: (phase: ReadPhase) => void | Promise<void>;
  /** Clock override for tests. */
  now?: () => Date;
}

export const DEFAULT_READ_LIMITS = {
  maxFileBytes: 512 * MiB,
  maxUncompressedBytes: 4096 * MiB,
  timeoutMs: 300_000,
  maxDepth: 512,
  maxTokenChars: MiB,
  maxShips: 100_000,
  maxExtensions: 10_000,
  maxPlayerAssets: 1_000_000,
  maxStations: 10_000,
  maxStationModules: 10_000,
  maxTrades: 200_000,
  maxMoneyEntries: 1_000_000,
  minStableMs: 0,
} as const;

type ResolvedOptions = { -readonly [K in keyof typeof DEFAULT_READ_LIMITS]: number } & ReadOptions;

function mapStreamError(e: unknown, timedOut: boolean, timeoutMs: number): SaveReadError {
  if (isSaveReadError(e)) return e;
  if (timedOut) return new SaveReadError('TIMEOUT', `Leitura excedeu o tempo limite (${timeoutMs} ms).`, { timeoutMs }, { cause: e });
  const err = e as NodeJS.ErrnoException;
  if (err.code === 'Z_DATA_ERROR' || err.code === 'Z_BUF_ERROR' || err.code === 'Z_STREAM_ERROR' || err.errno === -3 || err.errno === -5) {
    const truncated = err.code === 'Z_BUF_ERROR' || /unexpected end of file/i.test(err.message);
    return new SaveReadError('GZIP_CORRUPT', truncated ? 'GZIP truncado (fim de arquivo inesperado).' : `GZIP corrompido: ${err.message}`, { truncated }, { cause: e });
  }
  if (typeof err.code === 'string' && /^E[A-Z]+$/.test(err.code)) {
    return new SaveReadError('IO_ERROR', `Erro de E/S (${err.code}).`, { errno: err.code }, { cause: e });
  }
  return new SaveReadError('INTERNAL', `Erro inesperado: ${err.message ?? String(e)}`, undefined, { cause: e });
}

function changed(phase: string, detail: string): SaveReadError {
  return new SaveReadError('SAVE_CHANGED_DURING_READ', `O save mudou durante a leitura (${phase}: ${detail}); resultado descartado.`, { phase, fields: detail });
}

class Deadline {
  readonly #at: number;
  constructor(readonly timeoutMs: number) {
    this.#at = Date.now() + timeoutMs;
  }
  check(): void {
    if (Date.now() > this.#at) throw new SaveReadError('TIMEOUT', `Leitura excedeu o tempo limite (${this.timeoutMs} ms).`, { timeoutMs: this.timeoutMs });
  }
  remainingMs(): number {
    return Math.max(1, this.#at - Date.now());
  }
}

/**
 * Reads an X4 save (.xml or .xml.gz) and returns a snapshot.
 *
 * Two phases, so the game is never kept waiting on the file:
 * 1. read — the raw bytes are copied into memory; the file is open with flag "r" only for this
 *    phase (well under a second for a real save) and is closed before parsing starts. Its identity
 *    (size, mtime, ctime, file id, volume) is compared at open and after the last byte through the
 *    descriptor and through the path: any change discards the bytes (SAVE_CHANGED_DURING_READ);
 * 2. parse — decompression and SAX parsing run over that consistent in-memory copy, with no handle
 *    on the file, so the game may rewrite, replace or delete the save meanwhile.
 *
 * Also: nothing is written anywhere; no DTD is accepted; tokens are bounded before they reach the
 * parser; retained memory is bounded by explicit limits; the whole document is parsed to its end,
 * so truncation is always detected.
 */
export async function readSaveSnapshot(inputPath: string, options: ReadOptions = {}): Promise<Snapshot> {
  const o: ResolvedOptions = { ...DEFAULT_READ_LIMITS, ...options };
  const now = options.now ?? ((): Date => new Date());
  const started = Date.now();
  const deadline = new Deadline(o.timeoutMs);
  const real = await authorizeSavePath(inputPath, options.allowedRoots ?? []);

  const pathBefore = identityOf(
    await stat(real, { bigint: true }).catch((e: unknown) => {
      throw mapStreamError(e, false, o.timeoutMs);
    }),
  );
  const ageMs = Math.max(0, started - Number(pathBefore.mtimeNs / 1_000_000n));
  if (o.minStableMs > 0 && ageMs < o.minStableMs) {
    throw new SaveReadError('SAVE_UNSTABLE', `Save modificado há ${ageMs} ms (< ${o.minStableMs} ms); o jogo pode estar gravando.`, { ageMs, minStableMs: o.minStableMs });
  }

  const raw = await readStable(real, pathBefore, o, deadline);
  await o.onPhase?.('parse');
  const parsed = await parse(raw.bytes, real, o, deadline);

  const result = parsed.snapshotParts;
  const finished = now();
  return {
    schemaVersion: SNAPSHOT_SCHEMA_VERSION,
    kind: 'snapshot',
    provenance: {
      source: 'save-file',
      file: {
        basename: path.basename(real),
        sizeBytes: raw.bytes.length,
        sha256: createHash('sha256').update(raw.bytes).digest('hex'),
        mtime: raw.mtime.toISOString(),
        compression: parsed.gzip ? 'gzip' : 'none',
        uncompressedBytes: parsed.uncompressedBytes,
      },
      stability: {
        verified: true,
        checks: [
          'caminho == descritor na abertura (tamanho, mtime, id do arquivo, volume)',
          'descritor inalterado após o último byte (tamanho, mtime, ctime)',
          'caminho == descritor após o último byte (tamanho, mtime, id do arquivo, volume)',
          'bytes lidos == tamanho, sem bytes além do fim; arquivo fechado antes do parse',
        ],
      },
      reader: { name: READER_NAME, version: READER_VERSION },
      observedAt: finished.toISOString(),
      durationMs: Date.now() - started,
    },
    freshness: result.freshness,
    campaign: result.campaign,
    player: result.player,
    ships: result.ships,
    stations: result.stations,
    economy: result.economy,
    fields: result.fields,
    crossChecks: result.crossChecks,
    warnings: [...parsed.warnings, ...result.warnings],
  };
}

/** Phase 1: copy the file into memory and prove the copy is one consistent version of it. */
async function readStable(real: string, pathBefore: FileIdentity, o: ResolvedOptions, deadline: Deadline): Promise<{ bytes: Buffer; mtime: Date }> {
  const fh: FileHandle = await open(real, 'r').catch((e: unknown) => {
    throw mapStreamError(e, false, o.timeoutMs);
  });
  try {
    await o.onPhase?.('read');
    const fdStat = await fh.stat({ bigint: true });
    const fdBefore = identityOf(fdStat);
    const atOpen = diffIdentity(pathBefore, fdBefore, PATH_FIELDS);
    if (atOpen.length > 0) throw changed('abertura', atOpen.join(', '));
    const size = Number(fdBefore.size);
    if (size > o.maxFileBytes) {
      throw new SaveReadError('FILE_TOO_LARGE', `Arquivo maior que o limite (${size} > ${o.maxFileBytes} bytes).`, { sizeBytes: size, maxFileBytes: o.maxFileBytes });
    }

    const bytes = Buffer.allocUnsafe(size);
    let offset = 0;
    while (offset < size) {
      deadline.check();
      const { bytesRead } = await fh.read(bytes, offset, Math.min(MiB, size - offset), offset);
      if (bytesRead === 0) throw changed('leitura', `arquivo encolheu para ${offset} bytes (esperado ${size})`);
      offset += bytesRead;
      await o.onProgress?.(offset);
    }
    const probe = Buffer.alloc(1);
    if ((await fh.read(probe, 0, 1, size)).bytesRead !== 0) throw changed('fim da leitura', `bytes além do tamanho ${size}`);

    const viaFd = diffIdentity(fdBefore, identityOf(await fh.stat({ bigint: true })), FD_FIELDS);
    if (viaFd.length > 0) throw changed('fim da leitura', `descritor: ${viaFd.join(', ')}`);
    let pathAfter: FileIdentity;
    try {
      pathAfter = identityOf(await stat(real, { bigint: true }));
    } catch {
      throw changed('fim da leitura', 'caminho: arquivo removido');
    }
    const viaPath = diffIdentity(fdBefore, pathAfter, PATH_FIELDS);
    if (viaPath.length > 0) throw changed('fim da leitura', `caminho: ${viaPath.join(', ')}`);
    return { bytes, mtime: fdStat.mtime };
  } catch (e) {
    throw mapStreamError(e, false, o.timeoutMs);
  } finally {
    await fh.close();
  }
}

/** Phase 2: decompress and parse the in-memory copy. The file is already closed. */
async function parse(
  bytes: Buffer,
  real: string,
  o: ResolvedOptions,
  deadline: Deadline,
): Promise<{ snapshotParts: ReturnType<SaveExtractor['finish']>; gzip: boolean; warnings: string[]; uncompressedBytes: number }> {
  const gzip = bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
  const warnings: string[] = [];
  const lowerName = path.basename(real).toLowerCase();
  if (gzip !== lowerName.endsWith('.gz')) {
    warnings.push(`Extensão não corresponde ao conteúdo: ${gzip ? 'conteúdo GZIP' : 'conteúdo não-GZIP'} em ${lowerName.endsWith('.gz') ? '.gz' : '.xml'}`);
  }

  const extractor = new SaveExtractor(
    {
      maxDepth: o.maxDepth,
      maxShips: o.maxShips,
      maxExtensions: o.maxExtensions,
      maxPlayerAssets: o.maxPlayerAssets,
      maxStations: o.maxStations,
      maxStationModules: o.maxStationModules,
      maxTrades: o.maxTrades,
      maxMoneyEntries: o.maxMoneyEntries,
    },
    { includeTrades: o.includeTrades === true, includeMoneyEntries: o.includeMoneyEntries === true },
  );
  const parser = new SaxesParser({ xmlns: false, position: true });
  parser.on('doctype', () => {
    throw new SaveReadError('XML_DOCTYPE_FORBIDDEN', 'DOCTYPE/DTD não é aceito em saves (proteção contra entidades externas e expansão).');
  });
  parser.on('opentag', (tag) => extractor.onOpen(tag.name, tag.attributes as Record<string, string>));
  parser.on('closetag', (tag) => extractor.onClose(tag.name));

  const guard = new TokenGuard(o.maxTokenChars);
  let uncompressedBytes = 0;
  let atEnd = false;
  let failure: SaveReadError | undefined;
  const decoder = new StringDecoder('utf8');
  const write = (text: string): void => {
    guard.scan(text);
    try {
      parser.write(text);
    } catch (e) {
      if (isSaveReadError(e)) throw e;
      throw new SaveReadError(atEnd ? 'XML_TRUNCATED' : 'XML_MALFORMED', `XML inválido: ${(e as Error).message}`, { line: parser.line, column: parser.column }, { cause: e });
    }
  };

  const consume = async (source: AsyncIterable<Buffer>): Promise<void> => {
    try {
      for await (const chunk of source) {
        uncompressedBytes += chunk.length;
        if (uncompressedBytes > o.maxUncompressedBytes) {
          throw new SaveReadError('DECOMPRESSED_TOO_LARGE', `XML descompactado maior que o limite (${o.maxUncompressedBytes} bytes).`, { maxUncompressedBytes: o.maxUncompressedBytes });
        }
        write(decoder.write(chunk));
      }
      atEnd = true;
      write(decoder.end());
      try {
        parser.close();
      } catch (e) {
        if (isSaveReadError(e)) throw e;
        throw new SaveReadError('XML_TRUNCATED', `XML incompleto ou truncado: ${(e as Error).message}`, { line: parser.line, column: parser.column }, { cause: e });
      }
    } catch (e) {
      // stream.pipeline may surface an AbortError instead of the error thrown by this
      // stage; keep the domain error so the caller always gets the precise code.
      if (isSaveReadError(e)) failure ??= e;
      throw e;
    }
  };

  // Yields to the event loop between chunks: parsing from memory must not starve timers and I/O
  // (the timeout below, or a server embedding the reader) for the whole document.
  async function* chunks(): AsyncGenerator<Buffer> {
    for (let i = 0; i < bytes.length; i += MiB) {
      await yieldToEventLoop();
      yield bytes.subarray(i, Math.min(bytes.length, i + MiB));
    }
  }

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, deadline.remainingMs());
  try {
    const source = Readable.from(chunks(), { objectMode: false });
    if (gzip) await pipeline(source, createGunzip(), consume, { signal: controller.signal });
    else await pipeline(source, consume, { signal: controller.signal });
  } catch (e) {
    throw failure ?? mapStreamError(e, timedOut, o.timeoutMs);
  } finally {
    clearTimeout(timer);
  }

  if (!extractor.rootClosed) {
    throw new SaveReadError('XML_TRUNCATED', 'Documento terminou antes de fechar <savegame>.');
  }
  return { snapshotParts: extractor.finish(), gzip, warnings, uncompressedBytes };
}
