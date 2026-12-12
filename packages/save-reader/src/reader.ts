import { createHash } from 'node:crypto';
import { open } from 'node:fs/promises';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { StringDecoder } from 'node:string_decoder';
import { createGunzip } from 'node:zlib';
import { SaxesParser } from 'saxes';
import { SNAPSHOT_SCHEMA_VERSION, type Snapshot } from '@aurora-x4/contracts';
import { authorizeSavePath } from './authorize.js';
import { SaveReadError, isSaveReadError } from './errors.js';
import { SaveExtractor } from './extractor.js';

export const READER_NAME = '@aurora-x4/save-reader';
export const READER_VERSION = '0.1.0';

const MiB = 1024 * 1024;

export interface ReadOptions {
  /** If non-empty, the save must be inside one of these directories. */
  allowedRoots?: readonly string[];
  /** Max size of the file on disk. Default 1 GiB. */
  maxFileBytes?: number;
  /** Max decompressed XML size. Default 4 GiB (a real 9.00 save measured 558 MB). */
  maxUncompressedBytes?: number;
  /** Wall-clock budget for the whole read. Default 300 s. */
  timeoutMs?: number;
  /** Max XML element depth. Default 512. */
  maxDepth?: number;
  /** Max player ships kept in memory. Default 100 000. */
  maxShips?: number;
  /** Max <patch> entries kept from info/patches. Default 10 000. */
  maxExtensions?: number;
  /** Clock override for tests. */
  now?: () => Date;
}

const DEFAULTS = {
  maxFileBytes: 1024 * MiB,
  maxUncompressedBytes: 4096 * MiB,
  timeoutMs: 300_000,
  maxDepth: 512,
  maxShips: 100_000,
  maxExtensions: 10_000,
} as const;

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

/**
 * Reads an X4 save (.xml or .xml.gz) in a single streaming pass and returns a snapshot.
 *
 * Guarantees:
 * - the file is opened with flag "r" only; nothing is ever written anywhere;
 * - memory is O(element depth + player ships), independent of file size;
 * - no DTD is accepted: any <!DOCTYPE> aborts the read, and saxes never resolves external entities;
 * - the whole document is parsed to its end, so truncation is always detected;
 * - size, depth, ship-count and time limits fail closed with explicit error codes.
 */
export async function readSaveSnapshot(inputPath: string, options: ReadOptions = {}): Promise<Snapshot> {
  const o = { ...DEFAULTS, ...options };
  const now = options.now ?? ((): Date => new Date());
  const started = Date.now();
  const real = await authorizeSavePath(inputPath, options.allowedRoots ?? []);

  const fh = await open(real, 'r').catch((e: unknown) => {
    throw mapStreamError(e, false, o.timeoutMs);
  });
  try {
    const st = await fh.stat();
    if (st.size > o.maxFileBytes) {
      throw new SaveReadError('FILE_TOO_LARGE', `Arquivo maior que o limite (${st.size} > ${o.maxFileBytes} bytes).`, { sizeBytes: st.size, maxFileBytes: o.maxFileBytes });
    }
    const magic = Buffer.alloc(2);
    const { bytesRead } = await fh.read(magic, 0, 2, 0);
    const gzip = bytesRead === 2 && magic[0] === 0x1f && magic[1] === 0x8b;
    const warnings: string[] = [];
    const lowerName = path.basename(real).toLowerCase();
    if (gzip !== lowerName.endsWith('.gz')) {
      warnings.push(`Extensão não corresponde ao conteúdo: ${gzip ? 'conteúdo GZIP' : 'conteúdo não-GZIP'} em ${lowerName.endsWith('.gz') ? '.gz' : '.xml'}`);
    }

    const hash = createHash('sha256');
    let compressedBytes = 0;
    const tap = new Transform({
      transform(chunk: Buffer, _enc, cb): void {
        hash.update(chunk);
        compressedBytes += chunk.length;
        cb(null, chunk);
      },
    });

    const extractor = new SaveExtractor({ maxDepth: o.maxDepth, maxShips: o.maxShips, maxExtensions: o.maxExtensions });
    const parser = new SaxesParser({ xmlns: false, position: true });
    parser.on('doctype', () => {
      throw new SaveReadError('XML_DOCTYPE_FORBIDDEN', 'DOCTYPE/DTD não é aceito em saves (proteção contra entidades externas e expansão).');
    });
    parser.on('opentag', (tag) => extractor.onOpen(tag.name, tag.attributes as Record<string, string>));
    parser.on('closetag', (tag) => extractor.onClose(tag.name));

    let uncompressedBytes = 0;
    let atEnd = false;
    let failure: SaveReadError | undefined;
    const decoder = new StringDecoder('utf8');
    const write = (text: string): void => {
      try {
        parser.write(text);
      } catch (e) {
        if (isSaveReadError(e)) throw e;
        throw new SaveReadError(atEnd ? 'XML_TRUNCATED' : 'XML_MALFORMED', `XML inválido: ${(e as Error).message}`, { line: parser.line, column: parser.column }, { cause: e });
      }
    };

    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, o.timeoutMs);
    try {
      const raw = fh.createReadStream({ start: 0, highWaterMark: MiB, autoClose: false });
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
      if (gzip) await pipeline(raw, tap, createGunzip(), consume, { signal: controller.signal });
      else await pipeline(raw, tap, consume, { signal: controller.signal });
    } catch (e) {
      throw failure ?? mapStreamError(e, timedOut, o.timeoutMs);
    } finally {
      clearTimeout(timer);
    }

    if (!extractor.rootClosed) {
      throw new SaveReadError('XML_TRUNCATED', 'Documento terminou antes de fechar <savegame>.');
    }
    const result = extractor.finish();
    const finished = now();
    return {
      schemaVersion: SNAPSHOT_SCHEMA_VERSION,
      kind: 'snapshot',
      provenance: {
        source: 'save-file',
        file: {
          basename: path.basename(real),
          sizeBytes: compressedBytes,
          sha256: hash.digest('hex'),
          mtime: st.mtime.toISOString(),
          compression: gzip ? 'gzip' : 'none',
          uncompressedBytes,
        },
        reader: { name: READER_NAME, version: READER_VERSION },
        observedAt: finished.toISOString(),
        durationMs: Date.now() - started,
      },
      freshness: result.freshness,
      campaign: result.campaign,
      player: result.player,
      ships: result.ships,
      fields: result.fields,
      crossChecks: result.crossChecks,
      warnings: [...warnings, ...result.warnings],
    };
  } finally {
    await fh.close();
  }
}
