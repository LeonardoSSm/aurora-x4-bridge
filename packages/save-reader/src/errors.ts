import type { CliError, ErrorCode } from '@aurora-x4/contracts';

export class SaveReadError extends Error {
  readonly code: ErrorCode;
  readonly details: Record<string, string | number | boolean | null> | undefined;

  constructor(code: ErrorCode, message: string, details?: Record<string, string | number | boolean | null>, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'SaveReadError';
    this.code = code;
    this.details = details;
  }

  toCliError(): CliError {
    return this.details === undefined ? { code: this.code, message: this.message } : { code: this.code, message: this.message, details: this.details };
  }
}

export function isSaveReadError(e: unknown): e is SaveReadError {
  return e instanceof SaveReadError;
}
