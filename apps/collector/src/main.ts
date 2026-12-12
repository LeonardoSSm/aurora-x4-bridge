import { parseArgs } from 'node:util';
import { CLI_RESULT_SCHEMA_VERSION, type CliError, type CliResult, type ErrorCode, type RetriedAttempt } from '@aurora-x4/contracts';
import { READER_VERSION, isSaveReadError, readSaveSnapshot, type ReadOptions } from '@aurora-x4/save-reader';
import { LOGS_USAGE, runLogs, type LogFaults } from './logs-command.js';

export const DEFAULT_RETRIES = 2;
export const DEFAULT_RETRY_DELAY_MS = 1500;
export const DEFAULT_MIN_STABLE_MS = 2000;

export const USAGE = `aurora-x4-collector — leitor somente leitura de saves do X4 (C01) e de logs sintéticos (C02.1)

Uso:
  aurora-x4-collector snapshot --save <arquivo.xml|arquivo.xml.gz> [opções]
${LOGS_USAGE}

Opções de snapshot:
  --save <arquivo>          Save a ler (obrigatório, caminho explícito; nada é descoberto automaticamente)
  --allow-root <dir>        Restringe a leitura a esta pasta (repetível). Recomendado.
  --trades                  Inclui a lista completa de trades em economy.trades
  --money-log               Inclui cada movimentação do log money em economy.moneyEntries
  --retries <n>             Novas tentativas se o save mudar durante a leitura (padrão ${DEFAULT_RETRIES})
  --retry-delay-ms <n>      Espera entre tentativas (padrão ${DEFAULT_RETRY_DELAY_MS})
  --min-stable-ms <n>       Não lê arquivo modificado há menos que isso (padrão ${DEFAULT_MIN_STABLE_MS}; 0 desliga)
  --max-file-mb <n>         Tamanho máximo do arquivo em disco (padrão 1024)
  --max-uncompressed-mb <n> Tamanho máximo do XML descompactado (padrão 4096)
  --timeout-s <n>           Tempo máximo de cada leitura (padrão 300)
  --pretty                  JSON indentado
  -h, --help                Esta ajuda
  -v, --version             Versão

Saída: um único objeto JSON em stdout (schema ${CLI_RESULT_SCHEMA_VERSION}).
Códigos de saída: 0 sucesso; 2 uso/caminho inválido; 3 arquivo inválido, alterado durante a leitura ou limite excedido; 1 erro interno.
O save nunca é modificado: o arquivo é aberto apenas para leitura, sem lock explícito, e nada é gravado em disco.
Leia uma cópia estável (feita com o jogo fechado, ou de um save que o jogo não usa mais), nunca o quicksave/autosave
ativo: no Windows, um arquivo aberto pelo leitor pode fazer o save do jogo falhar. Se o arquivo mudar durante a
leitura, o resultado é descartado e a leitura é repetida.`;

const INPUT_ERRORS: ReadonlySet<ErrorCode> = new Set<ErrorCode>(['USAGE', 'PATH_NOT_AUTHORIZED', 'NOT_FOUND', 'NOT_A_FILE', 'UNSUPPORTED_EXTENSION']);
const RETRYABLE: ReadonlySet<ErrorCode> = new Set<ErrorCode>(['SAVE_CHANGED_DURING_READ', 'SAVE_UNSTABLE']);

export interface Io {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  /** Waits between retries; tests inject a fake. */
  sleep?: (ms: number) => Promise<void>;
  /** Extra reader options (tests only, e.g. a progress hook). */
  readOptions?: Partial<ReadOptions>;
  /** Fault injection for the logs subcommand (tests only). */
  logFaults?: LogFaults;
}

function exitCodeFor(code: ErrorCode): number {
  if (code === 'INTERNAL') return 1;
  return INPUT_ERRORS.has(code) ? 2 : 3;
}

function number(raw: string | undefined, flag: string, min: number): number | undefined {
  if (raw === undefined) return undefined;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < min) throw new UsageError(`${flag} deve ser um número ${min === 0 ? '>= 0' : 'positivo'}.`);
  return n;
}

class UsageError extends Error {}

function emit(io: Io, result: CliResult, pretty: boolean): void {
  io.stdout(`${JSON.stringify(result, null, pretty ? 2 : undefined)}\n`);
}

function fail(io: Io, error: CliError, pretty: boolean, attempts: number, retried: RetriedAttempt[] = []): number {
  emit(io, { schemaVersion: CLI_RESULT_SCHEMA_VERSION, ok: false, attempts, retried, error }, pretty);
  return exitCodeFor(error.code);
}

const realSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export async function run(argv: readonly string[], io: Io): Promise<number> {
  // Each subcommand parses its own options (strict), so snapshot flags never leak into logs and vice versa.
  if (argv[0] === 'logs') return runLogs(argv.slice(1), io);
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
        trades: { type: 'boolean', default: false },
        'money-log': { type: 'boolean', default: false },
        retries: { type: 'string' },
        'retry-delay-ms': { type: 'string' },
        'min-stable-ms': { type: 'string' },
        'max-file-mb': { type: 'string' },
        'max-uncompressed-mb': { type: 'string' },
        'timeout-s': { type: 'string' },
        pretty: { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h', default: false },
        version: { type: 'boolean', short: 'v', default: false },
      },
    }));
  } catch (e) {
    return fail(io, { code: 'USAGE', message: (e as Error).message }, false, 0);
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
    return fail(io, { code: 'USAGE', message: 'Comando esperado: snapshot ou logs. Use --help.' }, pretty, 0);
  }
  if (values.save === undefined) {
    return fail(io, { code: 'USAGE', message: '--save <arquivo> é obrigatório.' }, pretty, 0);
  }

  let options: ReadOptions;
  let retries: number;
  let retryDelayMs: number;
  try {
    const maxFileMb = number(values['max-file-mb'], '--max-file-mb', Number.MIN_VALUE);
    const maxUncompressedMb = number(values['max-uncompressed-mb'], '--max-uncompressed-mb', Number.MIN_VALUE);
    const timeoutS = number(values['timeout-s'], '--timeout-s', Number.MIN_VALUE);
    retries = Math.floor(number(values.retries, '--retries', 0) ?? DEFAULT_RETRIES);
    retryDelayMs = Math.floor(number(values['retry-delay-ms'], '--retry-delay-ms', 0) ?? DEFAULT_RETRY_DELAY_MS);
    const minStableMs = Math.floor(number(values['min-stable-ms'], '--min-stable-ms', 0) ?? DEFAULT_MIN_STABLE_MS);
    if (retries > 20) throw new UsageError('--retries deve ser no máximo 20.');
    options = {
      ...io.readOptions,
      allowedRoots: values['allow-root'] ?? [],
      includeTrades: values.trades === true,
      includeMoneyEntries: values['money-log'] === true,
      minStableMs,
      ...(maxFileMb === undefined ? {} : { maxFileBytes: Math.floor(maxFileMb * 1024 * 1024) }),
      ...(maxUncompressedMb === undefined ? {} : { maxUncompressedBytes: Math.floor(maxUncompressedMb * 1024 * 1024) }),
      ...(timeoutS === undefined ? {} : { timeoutMs: Math.floor(timeoutS * 1000) }),
    };
  } catch (e) {
    if (e instanceof UsageError) return fail(io, { code: 'USAGE', message: e.message }, pretty, 0);
    throw e;
  }

  const sleep = io.sleep ?? realSleep;
  const retried: RetriedAttempt[] = [];
  for (let attempt = 1; ; attempt++) {
    try {
      const snapshot = await readSaveSnapshot(values.save, options);
      emit(io, { schemaVersion: CLI_RESULT_SCHEMA_VERSION, ok: true, attempts: attempt, retried, snapshot }, pretty);
      return 0;
    } catch (e) {
      if (isSaveReadError(e)) {
        if (RETRYABLE.has(e.code) && attempt <= retries) {
          retried.push({ attempt, error: e.toCliError() });
          await sleep(retryDelayMs);
          continue;
        }
        return fail(io, e.toCliError(), pretty, attempt, retried);
      }
      return fail(io, { code: 'INTERNAL', message: e instanceof Error ? e.message : String(e) }, pretty, attempt, retried);
    }
  }
}
