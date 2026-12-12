import { parseArgs } from 'node:util';
import { CLI_RESULT_SCHEMA_VERSION, type CliError, type CliResult, type ErrorCode } from '@aurora-x4/contracts';
import { READER_VERSION, isSaveReadError, readSaveSnapshot, type ReadOptions } from '@aurora-x4/save-reader';

export const USAGE = `aurora-x4-collector — PoC somente leitura (C00)

Uso:
  aurora-x4-collector snapshot --save <arquivo.xml|arquivo.xml.gz> [opções]

Opções:
  --save <arquivo>          Save a ler (obrigatório, caminho explícito; nada é descoberto automaticamente)
  --allow-root <dir>        Restringe a leitura a esta pasta (repetível). Recomendado.
  --max-file-mb <n>         Tamanho máximo do arquivo em disco (padrão 1024)
  --max-uncompressed-mb <n> Tamanho máximo do XML descompactado (padrão 4096)
  --timeout-s <n>           Tempo máximo de leitura (padrão 300)
  --pretty                  JSON indentado
  -h, --help                Esta ajuda
  -v, --version             Versão

Saída: um único objeto JSON em stdout (schema ${CLI_RESULT_SCHEMA_VERSION}).
Códigos de saída: 0 sucesso; 2 uso/caminho inválido; 3 arquivo inválido ou limite excedido; 1 erro interno.
O save nunca é modificado: o arquivo é aberto apenas para leitura e nada é gravado em disco.`;

const INPUT_ERRORS: ReadonlySet<ErrorCode> = new Set<ErrorCode>(['USAGE', 'PATH_NOT_AUTHORIZED', 'NOT_FOUND', 'NOT_A_FILE', 'UNSUPPORTED_EXTENSION']);

export interface Io {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
}

function exitCodeFor(code: ErrorCode): number {
  if (code === 'INTERNAL') return 1;
  return INPUT_ERRORS.has(code) ? 2 : 3;
}

function positiveNumber(raw: string | undefined, flag: string): number | undefined {
  if (raw === undefined) return undefined;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) throw new UsageError(`${flag} deve ser um número positivo.`);
  return n;
}

class UsageError extends Error {}

function emit(io: Io, result: CliResult, pretty: boolean): void {
  io.stdout(`${JSON.stringify(result, null, pretty ? 2 : undefined)}\n`);
}

function fail(io: Io, error: CliError, pretty: boolean): number {
  emit(io, { schemaVersion: CLI_RESULT_SCHEMA_VERSION, ok: false, error }, pretty);
  return exitCodeFor(error.code);
}

export async function run(argv: readonly string[], io: Io): Promise<number> {
  let values;
  let positionals: string[];
  try {
    ({ values, positionals } = parseArgs({
      args: [...argv],
      allowPositionals: true,
      strict: true,
      options: {
        save: { type: 'string' },
        'allow-root': { type: 'string', multiple: true },
        'max-file-mb': { type: 'string' },
        'max-uncompressed-mb': { type: 'string' },
        'timeout-s': { type: 'string' },
        pretty: { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h', default: false },
        version: { type: 'boolean', short: 'v', default: false },
      },
    }));
  } catch (e) {
    return fail(io, { code: 'USAGE', message: (e as Error).message }, false);
  }
  const pretty = values.pretty === true;
  if (values.help === true) {
    io.stderr(`${USAGE}\n`);
    return 0;
  }
  if (values.version === true) {
    io.stdout(`${READER_VERSION}\n`);
    return 0;
  }
  if (positionals.length !== 1 || positionals[0] !== 'snapshot') {
    return fail(io, { code: 'USAGE', message: 'Comando esperado: snapshot. Use --help.' }, pretty);
  }
  if (values.save === undefined) {
    return fail(io, { code: 'USAGE', message: '--save <arquivo> é obrigatório.' }, pretty);
  }

  let options: ReadOptions;
  try {
    const maxFileMb = positiveNumber(values['max-file-mb'], '--max-file-mb');
    const maxUncompressedMb = positiveNumber(values['max-uncompressed-mb'], '--max-uncompressed-mb');
    const timeoutS = positiveNumber(values['timeout-s'], '--timeout-s');
    options = {
      allowedRoots: values['allow-root'] ?? [],
      ...(maxFileMb === undefined ? {} : { maxFileBytes: Math.floor(maxFileMb * 1024 * 1024) }),
      ...(maxUncompressedMb === undefined ? {} : { maxUncompressedBytes: Math.floor(maxUncompressedMb * 1024 * 1024) }),
      ...(timeoutS === undefined ? {} : { timeoutMs: Math.floor(timeoutS * 1000) }),
    };
  } catch (e) {
    if (e instanceof UsageError) return fail(io, { code: 'USAGE', message: e.message }, pretty);
    throw e;
  }

  try {
    const snapshot = await readSaveSnapshot(values.save, options);
    emit(io, { schemaVersion: CLI_RESULT_SCHEMA_VERSION, ok: true, snapshot }, pretty);
    return 0;
  } catch (e) {
    if (isSaveReadError(e)) return fail(io, e.toCliError(), pretty);
    return fail(io, { code: 'INTERNAL', message: e instanceof Error ? e.message : String(e) }, pretty);
  }
}
