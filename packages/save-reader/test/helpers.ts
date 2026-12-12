import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

export const FIXTURES = fileURLToPath(new URL('../../../fixtures/', import.meta.url));
export const SYNTHETIC = path.join(FIXTURES, 'synthetic-save.xml');
export const MINIMAL = path.join(FIXTURES, 'synthetic-save-minimal.xml');
export const C01 = path.join(FIXTURES, 'synthetic-save-c01.xml');

export async function makeTmp(): Promise<{ dir: string; cleanup: () => Promise<void> }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'aurora-x4-test-'));
  return { dir, cleanup: () => rm(dir, { recursive: true, force: true }) };
}

export async function writeGz(src: string, dest: string): Promise<void> {
  await writeFile(dest, gzipSync(await readFile(src)));
}

export async function fingerprint(file: string): Promise<{ sha256: string; size: number; mtimeMs: number }> {
  const [buf, st] = await Promise.all([readFile(file), stat(file)]);
  return { sha256: createHash('sha256').update(buf).digest('hex'), size: st.size, mtimeMs: st.mtimeMs };
}

/** Writes a large but valid save: `n` NPC components plus `playerShips` player ships. */
export async function writeLargeSave(dest: string, n: number, playerShips = 3): Promise<void> {
  const out = createWriteStream(dest);
  const write = (s: string): Promise<void> =>
    new Promise((resolve, reject) => {
      if (out.write(s)) {
        resolve();
        return;
      }
      const onError = (e: Error): void => {
        out.off('drain', onDrain);
        reject(e);
      };
      const onDrain = (): void => {
        out.off('error', onError);
        resolve();
      };
      out.once('drain', onDrain).once('error', onError);
    });
  await write('<?xml version="1.0" encoding="UTF-8"?>\n<savegame><info><game id="X4" version="900" modified="0" time="1"/><player money="100"/></info><universe>');
  await write('<component class="sector" macro="big_sector_macro" id="[0x2]"><connections>');
  const block: string[] = [];
  for (let i = 0; i < 1000; i++) {
    block.push(`<connection connection="c"><component class="ship_s" macro="ship_npc_filler_macro" owner="argon" code="NPC-${i}" id="[0x${(0x100000 + i).toString(16)}]" name="filler filler filler filler filler filler filler filler"/></connection>\n`);
  }
  const chunk = block.join('');
  for (let i = 0; i < n / 1000; i++) await write(chunk);
  for (let i = 0; i < playerShips; i++) {
    await write(`<connection connection="c"><component class="ship_m" macro="ship_player_macro" owner="player" code="PLY-${i}" id="[0x${(0x900000 + i).toString(16)}]"/></connection>`);
  }
  await write('</connections></component></universe><stats><stat id="ships_owned" value="' + playerShips + '"/></stats></savegame>\n');
  await new Promise<void>((resolve, reject) => out.end((e?: Error | null) => (e ? reject(e) : resolve())));
}
