import { realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { SaveReadError } from './errors.js';

const ACCEPTED_SUFFIXES = ['.xml', '.xml.gz'] as const;

function normalizeForCompare(p: string): string {
  return process.platform === 'win32' ? p.toLowerCase() : p;
}

function isInside(root: string, candidate: string): boolean {
  const rel = path.relative(normalizeForCompare(root), normalizeForCompare(candidate));
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

async function resolveReal(p: string): Promise<string> {
  try {
    return await realpath(path.resolve(p));
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      throw new SaveReadError('NOT_FOUND', `Arquivo não encontrado: ${path.basename(p)}`, undefined, { cause: e });
    }
    throw new SaveReadError('IO_ERROR', `Falha ao resolver caminho (${code ?? 'erro desconhecido'}): ${path.basename(p)}`, undefined, { cause: e });
  }
}

/**
 * Validates an explicitly given save path and returns its real (symlink-free) path.
 *
 * Rules:
 * - the path must be given explicitly (no discovery, no globbing);
 * - it must resolve to a regular file named `*.xml` or `*.xml.gz` (checked on the real target, so a
 *   symlink cannot smuggle in another file type);
 * - when `allowedRoots` is non-empty, the real path must be inside one of the (real) roots.
 *
 * Error messages carry only the file name, never the full path (paths can contain personal data).
 */
export async function authorizeSavePath(input: string, allowedRoots: readonly string[] = []): Promise<string> {
  if (input.trim() === '') {
    throw new SaveReadError('USAGE', 'Caminho do save não informado.');
  }
  const real = await resolveReal(input);
  const info = await stat(real);
  if (!info.isFile()) {
    throw new SaveReadError('NOT_A_FILE', `Não é um arquivo regular: ${path.basename(real)}`);
  }
  const lower = path.basename(real).toLowerCase();
  if (!ACCEPTED_SUFFIXES.some((s) => lower.endsWith(s))) {
    throw new SaveReadError('UNSUPPORTED_EXTENSION', `Extensão não suportada (aceito: ${ACCEPTED_SUFFIXES.join(', ')}): ${path.basename(real)}`);
  }
  if (allowedRoots.length > 0) {
    const roots = await Promise.all(allowedRoots.map(resolveReal));
    if (!roots.some((r) => isInside(r, real))) {
      throw new SaveReadError('PATH_NOT_AUTHORIZED', `Arquivo fora das raízes autorizadas: ${path.basename(real)}`, { allowedRoots: roots.length });
    }
  }
  return real;
}
