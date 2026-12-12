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
  type LogGap,
  type LogIngestResult,
  type LogIngestStats,
  type QuarantineEntry,
  type TradeEvent,
} from '@aurora-x4/contracts';
import { FileCheckpointStore, TelemetryIngestor, ingestOnce, isLogIngestError } from '@aurora-x4/log-ingest';

export const DEFAULT_MAX_PASSES = 1000;

export const LOGS_USAGE = `  aurora-x4-collector logs --synthetic --log <arquivo> --state-dir <dir> [opções]

Opções de logs (C02.1: somente logs sintéticos; logs reais do jogo não são homologados):
  --synthetic               Obrigatório: declara que o arquivo é sintético (o resultado nunca é evidência do jogo)
  --log <arquivo>           Arquivo de log a acompanhar (caminho explícito)
  --state-dir <dir>         Pasta local do checkpoint (absoluta; fora de qualquer repositório e da pasta do log)
  --logical-name <nome>     Nome do fluxo no checkpoint (padrão: synthetic)
  --rotated <arquivo>       Onde o arquivo pode estar depois de rotacionado (repetível); sem isso, rotação vira lacuna
  --max-passes <n>          Máximo de lotes nesta execução (padrão ${DEFAULT_MAX_PASSES})
  --reset-corrupt-checkpoint  Move um checkpoint corrompido de lado e recomeça (registra lacuna checkpoint-reset)
  --pretty                  JSON indentado
Saída: um objeto JSON (schema ${LOG_COMMAND_RESULT_SCHEMA_VERSION}). Entrega pelo menos uma vez: depois de uma falha,
linhas podem ser entregues de novo; deduplique por eventId. O log é aberto só para leitura.`;

const EXIT: Record<LogCommandErrorCode, number> = {
  USAGE: 2,
  INVALID_OPTION: 2,
  NOT_A_FILE: 2,
  STATE_DIR_REFUSED: 2,
  TRANSPORT_NOT_HOMOLOGATED: 2,
  CHECKPOINT_CORRUPT: 3,
  CHECKPOINT_MISMATCH: 3,
  INTERNAL: 1,
};

export interface LogsIo {
  stdout: (text: string) => void;
  /** Wall clock for observedAt (tests inject a fixed one). */
  now?: () => Date;
}

function out(io: LogsIo, r: LogCommandResult, pretty: boolean): number {
  io.stdout(`${JSON.stringify(r, null, pretty ? 2 : undefined)}\n`);
  return r.ok ? 0 : EXIT[r.error.code];
}

function failure(io: LogsIo, code: LogCommandErrorCode, message: string, pretty: boolean): number {
  return out(io, { schemaVersion: LOG_COMMAND_RESULT_SCHEMA_VERSION, ok: false, error: { code, message } }, pretty);
}

function addStats(a: LogIngestStats, b: LogIngestStats): void {
  for (const k of Object.keys(a) as (keyof LogIngestStats)[]) a[k] += b[k];
}

export async function runLogs(argv: readonly string[], io: LogsIo): Promise<number> {
  let values;
  try {
    ({ values } = parseArgs({
      args: [...argv],
      allowPositionals: true,
      strict: true,
      options: {
        synthetic: { type: 'boolean', default: false },
        log: { type: 'string' },
        'state-dir': { type: 'string' },
        'logical-name': { type: 'string', default: 'synthetic' },
        rotated: { type: 'string', multiple: true },
        'max-passes': { type: 'string' },
        'reset-corrupt-checkpoint': { type: 'boolean', default: false },
        pretty: { type: 'boolean', default: false },
      },
    }));
  } catch (e) {
    return failure(io, 'USAGE', (e as Error).message, false);
  }
  const pretty = values.pretty === true;
  if (values.synthetic !== true) {
    return failure(io, 'TRANSPORT_NOT_HOMOLOGATED', '--synthetic é obrigatório: no C02.1 só logs sintéticos são aceitos; leitura de logs reais do jogo depende de autorização do PO (C02.2).', pretty);
  }
  if (values.log === undefined || values['state-dir'] === undefined) return failure(io, 'USAGE', '--log e --state-dir são obrigatórios.', pretty);
  const maxPasses = values['max-passes'] === undefined ? DEFAULT_MAX_PASSES : Number(values['max-passes']);
  if (!Number.isSafeInteger(maxPasses) || maxPasses < 1) return failure(io, 'USAGE', '--max-passes deve ser um inteiro positivo.', pretty);

  const logPath = path.resolve(values.log);
  const logicalName = values['logical-name'] ?? 'synthetic';
  try {
    const store = await FileCheckpointStore.open(values['state-dir'], logicalName, { logPath });
    const ledger = new TradeLedger();
    const ingestor = new TelemetryIngestor({ ledger, transport: 'synthetic', ...(io.now === undefined ? {} : { now: io.now }) });
    const stats: LogIngestStats = { linesRead: 0, foreignLines: 0, modLines: 0, quarantined: 0, windowsAccepted: 0, tradesAdded: 0, tradesDuplicate: 0, tradesRevived: 0, reloads: 0 };
    const gaps: LogGap[] = [];
    const quarantine: QuarantineEntry[] = [];
    const trades = new Map<string, TradeEvent>();
    let passes = 0;
    let last;
    do {
      last = await ingestOnce({
        path: logPath,
        store,
        consumer: ingestor,
        logicalName,
        rotatedPaths: (values.rotated ?? []).map((p) => path.resolve(p)),
        onCorruptCheckpoint: values['reset-corrupt-checkpoint'] === true ? 'reset' : 'fail',
      });
      passes++;
      if (last.fileState !== 'ok') break;
      const rep = ingestor.report;
      addStats(stats, rep.stats);
      gaps.push(...rep.gaps);
      quarantine.push(...rep.quarantine);
      for (const t of rep.trades) trades.set(t.eventId, t);
    } while (last.poll.more && passes < maxPasses);
    // Trades superseded later in this run (reload) are not reported as active.
    const active = new Set(ledger.active().map((e) => e.eventId));
    const result: LogIngestResult = {
      schemaVersion: LOG_INGEST_RESULT_SCHEMA_VERSION,
      transport: 'synthetic',
      evidence: 'synthetic',
      protocol: `${MOD_LINE_MARKER}|${MOD_LINE_VERSION}`,
      protocolStatus: 'proposed-unverified',
      logicalName,
      fileState: last.fileState,
      committedOffset: last.committed?.offset ?? '0',
      generation: last.committed?.generation ?? 0,
      binding: ingestor.report.binding,
      stats,
      gaps,
      quarantine,
      trades: [...trades.values()].filter((t) => active.has(t.eventId)),
    };
    return out(io, { schemaVersion: LOG_COMMAND_RESULT_SCHEMA_VERSION, ok: true, passes, result }, pretty);
  } catch (e) {
    if (isLogIngestError(e)) return failure(io, e.code, e.message, pretty);
    return failure(io, 'INTERNAL', e instanceof Error ? e.message : String(e), pretty);
  }
}
