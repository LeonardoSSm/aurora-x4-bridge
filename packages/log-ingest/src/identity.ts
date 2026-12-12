import { createHash } from 'node:crypto';
import type { BigIntStats } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import type { ContentAnchor, LogFileIdentity } from '@aurora-x4/contracts';

export function logFileIdentity(st: BigIntStats): LogFileIdentity {
  const strong = st.ino !== 0n;
  const birth = st.birthtimeNs;
  return {
    dev: st.dev.toString(),
    ino: st.ino.toString(),
    birthtimeNs: birth.toString(),
    confidence: strong ? 'strong' : 'weak',
    fileKey: strong ? `${st.dev}:${st.ino}:${birth}` : `weak:${st.dev}:${birth}`,
  };
}

/**
 * Same file object? With strong identity the inode (file index on Windows) decides. Birth time is
 * compared only when both sides report it: NTFS name tunneling may hand an old creation time to a
 * new file, so birth time alone never proves continuity. Weak identity (inode 0) can only say
 * "maybe the same"; the caller must then check content anchors.
 */
export function sameFile(a: LogFileIdentity, b: LogFileIdentity): boolean {
  if (a.dev !== b.dev) return false;
  if (a.confidence === 'strong' && b.confidence === 'strong' && a.ino !== b.ino) return false;
  if (a.confidence !== b.confidence) return false;
  if (a.birthtimeNs !== '0' && b.birthtimeNs !== '0' && a.birthtimeNs !== b.birthtimeNs) return false;
  return true;
}

export function sha256(data: Uint8Array | string): string {
  return createHash('sha256').update(data).digest('hex');
}

export function anchorOf(bytes: Uint8Array, start: bigint): ContentAnchor {
  return { start: start.toString(), length: bytes.length, sha256: sha256(bytes) };
}

/** Reads the anchored range and compares its hash. A short read (file now shorter) is a mismatch. */
export async function anchorMatches(fd: FileHandle, anchor: ContentAnchor): Promise<boolean> {
  if (anchor.length === 0) return true;
  const buf = Buffer.alloc(anchor.length);
  let got = 0;
  const start = BigInt(anchor.start);
  while (got < anchor.length) {
    const { bytesRead } = await fd.read(buf, got, anchor.length - got, Number(start) + got);
    if (bytesRead === 0) return false;
    got += bytesRead;
  }
  return sha256(buf) === anchor.sha256;
}

/**
 * Exact identity, for the same open: the path's stat and the descriptor's fstat must describe the same
 * file (guards the race where the path is swapped between stat and open). Stricter than sameFile.
 */
export function sameIdentity(a: LogFileIdentity, b: LogFileIdentity): boolean {
  return a.fileKey === b.fileKey && a.dev === b.dev && a.ino === b.ino && a.birthtimeNs === b.birthtimeNs;
}
