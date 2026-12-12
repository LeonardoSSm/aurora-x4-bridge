import { appendFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach } from 'vitest';
import { TradeLedger } from '@aurora-x4/contracts';
import { FileCheckpointStore, TelemetryIngestor, ingestOnce, type IngestOnceOptions } from '@aurora-x4/log-ingest';

const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});

/** A fresh temp directory (outside any repository), removed after the test. */
export async function tempDir(prefix = 'ax4-log-'): Promise<string> {
  const d = await mkdtemp(path.join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}

/** A log dir and a separate state dir, as the store requires. */
export async function workspace(): Promise<{ logDir: string; stateDir: string; log: string }> {
  const root = await tempDir();
  const logDir = path.join(root, 'logs');
  const stateDir = path.join(root, 'state');
  await writeFile(path.join(root, '.keep'), '');
  const { mkdir } = await import('node:fs/promises');
  await mkdir(logDir);
  return { logDir, stateDir, log: path.join(logDir, 'synthetic.txt') };
}

export const put = (file: string, text: string | Buffer): Promise<void> => writeFile(file, text);
export const add = (file: string, text: string | Buffer): Promise<void> => appendFile(file, text);

// Lines of the proposed mod protocol (AURORA-X4|v1). All ids here are synthetic; object ids are
// canonical decimals, as in trade-event/0.1 (the save's [0x..] form is not part of the protocol).
export const L = {
  session: (campaign: string, session: string, event: 'start' | 'loaded' = 'start', t = '0'): string => `AURORA-X4|v1|session|campaign=${campaign}|session=${session}|event=${event}|t=${t}\n`,
  begin: (read: string, from: string, to: string): string => `AURORA-X4|v1|window-begin|read=${read}|from=${from}|to=${to}\n`,
  trade: (read: string, t: string, ware = 'ore', buyer = '32', seller = '16', price = '1000', amount = '5'): string =>
    `AURORA-X4|v1|trade|read=${read}|t=${t}|ware=${ware}|buyer=${buyer}|seller=${seller}|price=${price}|amount=${amount}\n`,
  end: (read: string, count: number): string => `AURORA-X4|v1|window-end|read=${read}|count=${count}\n`,
  foreign: (text = '[General] 12.000 [INFO   ] linha comum do jogo'): string => `${text}\n`,
};

/** A complete window with `n` distinct trades at instants from..from+n-1. */
export function window(read: string, from: number, n: number): string {
  let s = L.begin(read, String(from), String(from + Math.max(0, n - 1)));
  for (let i = 0; i < n; i++) s += L.trade(read, String(from + i), 'ore', '32', '16', String(1000 + i));
  return s + L.end(read, n);
}

export const FIXED_NOW = (): Date => new Date('2026-12-12T12:00:00.000Z');

export interface Pipeline {
  ledger: TradeLedger;
  ingestor: TelemetryIngestor;
  store: FileCheckpointStore;
  run: (extra?: Partial<IngestOnceOptions>) => ReturnType<typeof ingestOnce>;
}

/** Ledger + ingestor + store over one synthetic log. A new pipeline over the same dirs = a restart. */
export async function pipeline(ws: { stateDir: string; log: string }, opts: Partial<IngestOnceOptions> = {}, ledger = new TradeLedger()): Promise<Pipeline> {
  const ingestor = new TelemetryIngestor({ ledger, transport: 'synthetic', now: FIXED_NOW });
  const store = await FileCheckpointStore.open(ws.stateDir, 'synthetic', { logPath: ws.log });
  const run = (extra: Partial<IngestOnceOptions> = {}): ReturnType<typeof ingestOnce> =>
    ingestOnce({ path: ws.log, store, consumer: ingestor, logicalName: 'synthetic', ...opts, ...extra });
  return { ledger, ingestor, store, run };
}
