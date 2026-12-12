import path from 'node:path';
import { parseArgs } from 'node:util';
import {
  LOG_COMMAND_RESULT_SCHEMA_VERSION,
  LOG_INGEST_RESULT_SCHEMA_VERSION,
  MOD_LINE_MARKER,
  MOD_LINE_VERSION,
  TradeLedger,
  type LogCommandErrorCode,
  type LogCommandResult,
  type LogIngestResult,
  type LogIngestStats,
  type TailCheckpoint,
} from '@aurora-x4/contracts';
import { DeliveryOutboxConsumer, FileCheckpointStore, TelemetryIngestor, ingestOnce, isLogIngestError } from '@aurora-x4/log-ingest';

export const DEFAULT_MAX_PASSES = 1000;
export const DEFAULT_MAX_PENDING = 10_000;

export const LOGS_USAGE = `  aurora-x4-collector logs --synthetic --log <arquivo> --state-dir <dir> [opções]
  aurora-x4-collector logs --synthetic --log <arquivo> --state-dir <dir> --ack <seq>

Opções de logs (C02.1: só o transporte sintético; o transporte game-log não é homologado):
  --synthetic               Obrigatório. Declaração do operador de que o arquivo é sintético (não é prova de
                            origem): o resultado nunca é evidência do jogo. Não aponte para logs reais.
  --log <arquivo>           Arquivo de log a acompanhar (caminho explícito)
  --state-dir <dir>         Pasta local do checkpoint (absoluta; fora de qualquer repositório e da pasta do log,
                            comparadas pelo caminho físico)
  --logical-name <nome>     Nome do fluxo no checkpoint (padrão: synthetic)
  --rotated <arquivo>       Onde o arquivo pode estar depois de rotacionado (repetível); sem isso, rotação vira lacuna
  --max-passes <n>          Máximo de lotes nesta execução (padrão ${DEFAULT_MAX_PASSES})
  --max-records <n>         Máximo de linhas por lote (padrão 10000)
  --max-pending <n>         Entregas sem ACK que impedem o próximo lote (padrão ${DEFAULT_MAX_PENDING}); limiar, não teto
  --ack <seq>               ACK cumulativo: confirma até <seq> (inclusive) e não lê o log. Só envie depois de
                            persistir todos os efeitos até <seq>
  --reset-corrupt-checkpoint  Recomeça diante de checkpoint corrompido (cópia preservada; lacuna checkpoint-reset).
                            O seq volta a 1: não use se já houve consumidor ou ACK (use um checkpoint novo)
  --break-stale-lock        Quebra o lock de um coletor cujo processo não existe mais neste computador.
                            Manutenção exclusiva: não use com outra instância iniciando
  --pretty                  JSON indentado
Saída: um objeto JSON (schema ${LOG_COMMAND_RESULT_SCHEMA_VERSION}). Entrega durável: cada efeito vira uma entrega
numerada (seq) gravada junto com o checkpoint e repetida em toda execução até "--ack <seq>". Ler stdout não é ACK.
Duplicatas são esperadas (mesmo seq no mesmo checkpoint; trades com o mesmo eventId). Um coletor por checkpoint
(lock). Durabilidade contra falha de processo, não queda de energia. Homologado só para logs sintéticos (ADR 0008).`;

const EXIT: Record<LogCommandErrorCode, number> = {
  USAGE: 2,
  INVALID_OPTION: 2,
  NOT_A_FILE: 2,
  STATE_DIR_REFUSED: 2,
  TRANSPORT_NOT_HOMOLOGATED: 2,
  CHECKPOINT_CORRUPT: 3,
  CHECKPOINT_MISMATCH: 3,
  CHECKPOINT_LOCKED: 3,
  CHECKPOINT_CONFLICT: 3,
  INTERNAL: 1,
};

/** Test-only fault injection: throwing from a hook simulates a crash at that point. */
export interface LogFaults {
  beforePass?: (pass: number) => void;
  afterCommit?: (pass: number) => void;
  beforeOutput?: () => void;
}

export interface LogsIo {
  stdout: (text: string) => void;
  /** Wall clock for observedAt (tests inject a fixed one). */
  now?: () => Date;
  logFaults?: LogFaults;
}

function out(io: LogsIo, r: LogCommandResult, pretty: boolean): number {
  io.stdout(`${JSON.stringify(r, null, pretty ? 2 : undefined)}\n`);
  return r.ok ? 0 : EXIT[r.error.code];
}

function failure(io: LogsIo, code: LogCommandErrorCode, message: string, pretty: boolean): number {
  return out(io, { schemaVersion: LOG_COMMAND_RESULT_SCHEMA_VERSION, ok: false, error: { code, message } }, pretty);
}

function emptyStats(): LogIngestStats {
  return { linesRead: 0, foreignLines: 0, modLines: 0, quarantined: 0, windowsAccepted: 0, tradesAdded: 0, tradesDuplicate: 0, tradesRevived: 0, reloads: 0 };
}

function positiveInt(raw: string | undefined, flag: string, fallback: number, min = 1): number {
  if (raw === undefined) return fallback;
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n < min) throw new UsageError(`${flag} deve ser um inteiro ${min === 0 ? '>= 0' : 'positivo'}.`);
  return n;
}

class UsageError extends Error {}

export async function runLogs(argv: readonly string[], io: LogsIo): Promise<number> {
  let values;
  try {
    ({ values } = parseArgs({
      args: [...argv],
      allowPositionals: false,
      strict: true,
      options: {
        synthetic: { type: 'boolean', default: false },
        log: { type: 'string' },
        'state-dir': { type: 'string' },
        'logical-name': { type: 'string', default: 'synthetic' },
        rotated: { type: 'string', multiple: true },
        'max-passes': { type: 'string' },
        'max-records': { type: 'string' },
        'max-pending': { type: 'string' },
        ack: { type: 'string' },
        'reset-corrupt-checkpoint': { type: 'boolean', default: false },
        'break-stale-lock': { type: 'boolean', default: false },
        pretty: { type: 'boolean', default: false },
      },
    }));
  } catch (e) {
    return failure(io, 'USAGE', (e as Error).message, false);
  }
  const pretty = values.pretty === true;
  if (values.synthetic !== true) {
    return failure(io, 'TRANSPORT_NOT_HOMOLOGATED', '--synthetic é obrigatório: no C02.1 só o transporte sintético é aceito; o transporte game-log depende de autorização do PO (C02.2).', pretty);
  }
  if (values.log === undefined || values['state-dir'] === undefined) return failure(io, 'USAGE', '--log e --state-dir são obrigatórios.', pretty);
  let maxPasses: number;
  let maxRecords: number;
  let maxPending: number;
  let ack: number | undefined;
  try {
    maxPasses = positiveInt(values['max-passes'], '--max-passes', DEFAULT_MAX_PASSES);
    maxRecords = positiveInt(values['max-records'], '--max-records', 10_000);
    maxPending = positiveInt(values['max-pending'], '--max-pending', DEFAULT_MAX_PENDING);
    ack = values.ack === undefined ? undefined : positiveInt(values.ack, '--ack', 0, 0);
  } catch (e) {
    if (e instanceof UsageError) return failure(io, 'USAGE', e.message, pretty);
    throw e;
  }

  const logPath = path.resolve(values.log);
  const logicalName = values['logical-name'] ?? 'synthetic';
  const rotatedPaths = (values.rotated ?? []).map((p) => path.resolve(p));
  let release: (() => Promise<void>) | undefined;
  try {
    const store = await FileCheckpointStore.open(values['state-dir'], logicalName, { logPath, rotatedPaths });
    release = await store.acquireLock({ breakStale: values['break-stale-lock'] === true });
    const ledger = new TradeLedger();
    const ingestor = new TelemetryIngestor({ ledger, transport: 'synthetic', ...(io.now === undefined ? {} : { now: io.now }) });
    const consumer = new DeliveryOutboxConsumer(ingestor, { maxPending });
    const stats = emptyStats();
    let passes = 0;
    let fileState: LogIngestResult['fileState'] = 'ok';
    let committed: TailCheckpoint | null;
    let backpressure = false;

    if (ack !== undefined) {
      const loaded = await store.load();
      consumer.restore(loaded?.consumer);
      try {
        consumer.ack(ack);
      } catch (e) {
        if (isLogIngestError(e) && e.code === 'INVALID_OPTION') return failure(io, 'USAGE', e.message, pretty);
        throw e;
      }
      committed = loaded?.tail ?? null;
      if (loaded !== null && ack > 0) await store.commit(loaded.tail, consumer.state());
    } else {
      for (;;) {
        passes++;
        io.logFaults?.beforePass?.(passes);
        const pass = await ingestOnce({ path: logPath, store, consumer, logicalName, rotatedPaths, maxRecords, onCorruptCheckpoint: values['reset-corrupt-checkpoint'] === true ? 'reset' : 'fail' });
        io.logFaults?.afterCommit?.(passes);
        committed = pass.committed;
        fileState = pass.fileState;
        backpressure = pass.backpressure;
        if (pass.poll !== null && pass.fileState === 'ok') {
          const s = ingestor.report.stats;
          for (const k of Object.keys(stats) as (keyof LogIngestStats)[]) stats[k] += s[k];
        }
        if (pass.backpressure || pass.fileState !== 'ok' || pass.poll?.more !== true || passes >= maxPasses) break;
      }
    }
    io.logFaults?.beforeOutput?.();
    const box = consumer.outbox;
    const result: LogIngestResult = {
      schemaVersion: LOG_INGEST_RESULT_SCHEMA_VERSION,
      transport: 'synthetic',
      evidence: 'synthetic',
      protocol: `${MOD_LINE_MARKER}|${MOD_LINE_VERSION}`,
      protocolStatus: 'proposed-unverified',
      logicalName,
      fileState,
      committedOffset: committed?.offset ?? '0',
      generation: committed?.generation ?? 0,
      binding: consumer.state().telemetry.binding,
      stats,
      deliveries: box.pending,
      lastSeq: box.nextSeq - 1,
      ackedThrough: box.ackedThrough,
      backpressure,
    };
    return out(io, { schemaVersion: LOG_COMMAND_RESULT_SCHEMA_VERSION, ok: true, passes, result }, pretty);
  } catch (e) {
    if (isLogIngestError(e)) return failure(io, e.code, e.message, pretty);
    return failure(io, 'INTERNAL', e instanceof Error ? e.message : String(e), pretty);
  } finally {
    await release?.();
  }
}
