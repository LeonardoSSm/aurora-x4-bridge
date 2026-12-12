export type LogIngestErrorCode =
  /** The log path exists but is not a regular file. */
  | 'NOT_A_FILE'
  /** The checkpoint file cannot be trusted (parse, checksum, schema or field error). */
  | 'CHECKPOINT_CORRUPT'
  /** The checkpoint belongs to another logical log. */
  | 'CHECKPOINT_MISMATCH'
  /** The state directory is not acceptable (inside a repository, next to the log, not absolute). */
  | 'STATE_DIR_REFUSED'
  /** Real game logs are not homologated in C02.1. */
  | 'TRANSPORT_NOT_HOMOLOGATED'
  | 'INVALID_OPTION';

export class LogIngestError extends Error {
  readonly code: LogIngestErrorCode;
  readonly details: Record<string, string | number | boolean | null> | undefined;

  constructor(code: LogIngestErrorCode, message: string, details?: Record<string, string | number | boolean | null>, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'LogIngestError';
    this.code = code;
    this.details = details;
  }
}

export function isLogIngestError(e: unknown): e is LogIngestError {
  return e instanceof LogIngestError;
}
