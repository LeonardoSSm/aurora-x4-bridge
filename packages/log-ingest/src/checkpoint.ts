import { isInt64String, LOG_CHECKPOINT_SCHEMA_VERSION, type ContentAnchor, type LogCheckpointFile, type TailCheckpoint } from '@aurora-x4/contracts';
import { sha256 } from './identity.js';

/** JSON with object keys sorted at every level, so equal values always hash equally. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const obj = value as Record<string, unknown>;
  return `{${Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`)
    .join(',')}}`;
}

export function checkpointChecksum(file: Omit<LogCheckpointFile, 'checksum'>): string {
  return sha256(canonicalJson(file));
}

export function sealCheckpoint(tail: TailCheckpoint, consumer: unknown, committedAt: string, revision = 1): LogCheckpointFile {
  const body = { schemaVersion: LOG_CHECKPOINT_SCHEMA_VERSION, revision, tail, consumer, committedAt };
  return { ...body, checksum: checkpointChecksum(body) };
}

const HEX64 = /^[0-9a-f]{64}$/;

function anchorErrors(a: unknown, name: string): string[] {
  if (a === null) return [];
  if (typeof a !== 'object') return [`${name}: object or null`];
  const v = a as Partial<ContentAnchor>;
  const e: string[] = [];
  if (!isInt64String(v.start) || BigInt(v.start) < 0n) e.push(`${name}.start`);
  if (!Number.isSafeInteger(v.length) || (v.length as number) < 0) e.push(`${name}.length`);
  if (typeof v.sha256 !== 'string' || !HEX64.test(v.sha256)) e.push(`${name}.sha256`);
  return e;
}

/** Contract violations of a tail checkpoint; empty means valid. */
export function validateTailCheckpoint(value: unknown): string[] {
  if (typeof value !== 'object' || value === null) return ['tail: object required'];
  const v = value as Record<string, unknown>;
  const e: string[] = [];
  if (typeof v['logicalName'] !== 'string' || v['logicalName'] === '') e.push('logicalName');
  const f = v['file'] as Record<string, unknown> | null | undefined;
  if (typeof f !== 'object' || f === null) e.push('file');
  else {
    for (const k of ['dev', 'ino', 'birthtimeNs']) if (!isInt64String(f[k])) e.push(`file.${k}`);
    if (f['confidence'] !== 'strong' && f['confidence'] !== 'weak') e.push('file.confidence');
    if (typeof f['fileKey'] !== 'string' || f['fileKey'] === '') e.push('file.fileKey');
  }
  if (!Number.isSafeInteger(v['generation']) || (v['generation'] as number) < 1) e.push('generation');
  for (const k of ['offset', 'lastObservedSize']) if (!isInt64String(v[k]) || BigInt(v[k]) < 0n) e.push(k);
  if (e.length === 0 && BigInt(v['offset'] as string) > BigInt(v['lastObservedSize'] as string)) e.push('offset > lastObservedSize');
  e.push(...anchorErrors(v['anchor'], 'anchor'), ...anchorErrors(v['firstLine'], 'firstLine'));
  const s = v['skipping'];
  if (s !== null) {
    const ls = (s as Record<string, unknown> | undefined)?.['lineStart'];
    if (typeof s !== 'object' || !isInt64String(ls)) e.push('skipping');
  }
  return e;
}

/** Parses and verifies a checkpoint file's text. Returns the errors instead of throwing. */
export function parseCheckpointFile(text: string): { ok: true; file: LogCheckpointFile } | { ok: false; errors: string[] } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    return { ok: false, errors: [`JSON inválido: ${(e as Error).message}`] };
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return { ok: false, errors: ['objeto esperado'] };
  const v = raw as Record<string, unknown>;
  const errors: string[] = [];
  if (v['schemaVersion'] !== LOG_CHECKPOINT_SCHEMA_VERSION) errors.push(`schemaVersion (esperado ${LOG_CHECKPOINT_SCHEMA_VERSION})`);
  if (!Number.isSafeInteger(v['revision']) || (v['revision'] as number) < 1) errors.push('revision');
  if (typeof v['committedAt'] !== 'string' || Number.isNaN(Date.parse(v['committedAt']))) errors.push('committedAt');
  if (typeof v['checksum'] !== 'string' || !HEX64.test(v['checksum'])) errors.push('checksum');
  errors.push(...validateTailCheckpoint(v['tail']));
  if (errors.length > 0) return { ok: false, errors };
  const { checksum, ...body } = v as unknown as LogCheckpointFile;
  if (checkpointChecksum(body) !== checksum) return { ok: false, errors: ['checksum não confere'] };
  return { ok: true, file: v as unknown as LogCheckpointFile };
}
