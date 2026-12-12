import { describe, expect, it } from 'vitest';
import type { LogFileIdentity } from '@aurora-x4/contracts';
import { sameFile, sameIdentity } from '@aurora-x4/log-ingest';

const id = (o: Partial<LogFileIdentity> = {}): LogFileIdentity => {
  const base = { dev: '1', ino: '100', birthtimeNs: '5', confidence: 'strong' as const, ...o };
  return { ...base, fileKey: o.fileKey ?? `${base.dev}:${base.ino}:${base.birthtimeNs}` };
};

describe('identidade física do arquivo (R4)', () => {
  it('sameFile: inode decide com identidade forte; birthtime só quando os dois lados informam', () => {
    expect(sameFile(id(), id())).toBe(true);
    expect(sameFile(id(), id({ ino: '101' }))).toBe(false);
    expect(sameFile(id(), id({ dev: '2' }))).toBe(false);
    expect(sameFile(id(), id({ birthtimeNs: '6' }))).toBe(false);
    expect(sameFile(id(), id({ birthtimeNs: '0' }))).toBe(true); // sistema sem birthtime: não decide
  });

  it('sameFile: identidade fraca (inode 0) só diz "talvez" e nunca casa com forte', () => {
    const weak = id({ ino: '0', confidence: 'weak', fileKey: 'weak:1:5' });
    expect(sameFile(weak, { ...weak })).toBe(true);
    expect(sameFile(weak, id())).toBe(false);
  });

  it('sameIdentity: stat do caminho e fstat do descritor precisam coincidir em tudo (troca entre stat e open)', () => {
    expect(sameIdentity(id(), id())).toBe(true);
    expect(sameIdentity(id(), id({ ino: '101' }))).toBe(false);
    expect(sameIdentity(id(), id({ dev: '2' }))).toBe(false);
    expect(sameIdentity(id(), id({ birthtimeNs: '0' }))).toBe(false); // mais estrita que sameFile
    expect(sameIdentity(id(), { ...id(), fileKey: 'outro' })).toBe(false);
  });
});
