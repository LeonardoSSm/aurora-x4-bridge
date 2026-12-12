export const LOG_INGEST_VERSION = '0.1.0';

export { canonicalJson, checkpointChecksum, parseCheckpointFile, sealCheckpoint, validateTailCheckpoint } from './checkpoint.js';
export { FileCheckpointStore, isInsidePath, physicalPath, type StoreOptions } from './checkpoint-store.js';
export { isLogIngestError, LogIngestError, type LogIngestErrorCode } from './errors.js';
export { anchorMatches, logFileIdentity, sameFile, sameIdentity } from './identity.js';
export { ANCHOR_BYTES, HEAD_BYTES, LineSplitter, type SplitterInit } from './lines.js';
export { follow, ingestOnce, type FollowOptions, type IngestOnceOptions, type IngestOnceOutcome } from './loop.js';
export { parseModLine, type ModLine, type ParsedLine } from './mod-line.js';
export { DeliveryOutboxConsumer, type DeliveringState, type OutboxOptions, type OutboxState } from './outbox.js';
export { DEFAULT_POLL, pollLog, type PollOptions, type PollResult } from './tailer.js';
export { TelemetryIngestor, type DeliveryBody, type IngestorReport, type IngestorState, type LogBatch, type LogConsumer, type TelemetryIngestorOptions } from './telemetry.js';
