import type { BigIntStats } from 'node:fs';

/**
 * Identity of one version of a file. Two observations with equal identity are the same bytes for
 * all practical purposes: a rewrite changes size/mtime/ctime, a replace-by-rename changes ino/dev.
 */
export interface FileIdentity {
  size: bigint;
  mtimeNs: bigint;
  ctimeNs: bigint;
  ino: bigint;
  dev: bigint;
}

export type IdentityField = keyof FileIdentity;

export function identityOf(st: BigIntStats): FileIdentity {
  return { size: st.size, mtimeNs: st.mtimeNs, ctimeNs: st.ctimeNs, ino: st.ino, dev: st.dev };
}

/** Names of the fields that differ. `ino` is ignored when a file system reports 0 for both. */
export function diffIdentity(a: FileIdentity, b: FileIdentity, fields: readonly IdentityField[]): IdentityField[] {
  return fields.filter((f) => {
    if (f === 'ino' && a.ino === 0n && b.ino === 0n) return false;
    return a[f] !== b[f];
  });
}

/** Fields compared through the open descriptor (same file object): content and metadata changes. */
export const FD_FIELDS: readonly IdentityField[] = ['size', 'mtimeNs', 'ctimeNs'];
/** Fields compared between the descriptor and the path: also detects the path now naming another file. */
export const PATH_FIELDS: readonly IdentityField[] = ['size', 'mtimeNs', 'ino', 'dev'];
