import { mkdir, rename, truncate } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { TailCheckpoint } from '@aurora-x4/contracts';
import { pollLog, type PollOptions } from '@aurora-x4/log-ingest';
import { add, put, tempDir } from './helpers.js';

const O: PollOptions = { logicalName: 'synthetic' };

async function file(): Promise<string> {
  return path.join(await tempDir(), 'synthetic.txt');
}

async function drain(p: string, cp: TailCheckpoint | null, o: PollOptions = O): Promise<{ texts: (string | null)[]; cp: TailCheckpoint | null; gaps: string[] }> {
  const texts: (string | null)[] = [];
  const gaps: string[] = [];
  for (let i = 0; i < 100; i++) {
    const r = await pollLog(p, cp, o);
    texts.push(...r.records.map((x) => x.text));
    gaps.push(...r.gaps.map((g) => g.kind));
    cp = r.checkpointAfter(r.records.length);
    if (!r.more) break;
  }
  return { texts, cp, gaps };
}

describe('pollLog: leitura incremental (R3)', () => {
  it('lê só linhas completas; a parcial fica para a próxima leitura; append continua do offset', async () => {
    const p = await file();
    await put(p, 'a\nb\npar');
    const r1 = await pollLog(p, null, O);
    expect(r1.records.map((r) => r.text)).toEqual(['a', 'b']);
    const cp1 = r1.checkpointAfter(2);
    expect(cp1).toMatchObject({ generation: 1, offset: '4', lastObservedSize: '7', skipping: null });
    await add(p, 'cial\nc\n');
    const r2 = await pollLog(p, cp1, O);
    expect(r2.records.map((r) => r.text)).toEqual(['parcial', 'c']);
    expect(r2.gaps).toEqual([]);
  });

  it('caractere UTF-8 cortado no fim do arquivo é completado na leitura seguinte', async () => {
    const p = await file();
    const euro = Buffer.from('€', 'utf8');
    await put(p, Buffer.concat([Buffer.from('preço '), euro.subarray(0, 1)]));
    const r1 = await pollLog(p, null, O);
    expect(r1.records).toEqual([]);
    await add(p, Buffer.concat([euro.subarray(1), Buffer.from('\n')]));
    const r2 = await pollLog(p, r1.checkpointAfter(0), O);
    expect(r2.records.map((r) => [r.status, r.text])).toEqual([['ok', 'preço €']]);
  });

  it('arquivo ausente: fileState missing e checkpoint intacto; quando aparece, é lido', async () => {
    const p = await file();
    const r0 = await pollLog(p, null, O);
    expect(r0.fileState).toBe('missing');
    expect(r0.checkpointAfter(0)).toBeNull();
    await put(p, 'x\n');
    const r1 = await pollLog(p, null, O);
    expect(r1.records.map((r) => r.text)).toEqual(['x']);
  });

  it('limites de registros e de bytes: more=true e a continuação não perde nem repete linhas', async () => {
    const p = await file();
    const lines = Array.from({ length: 50 }, (_, i) => `linha-${i}`);
    await put(p, `${lines.join('\n')}\n`);
    expect((await drain(p, null, { ...O, maxRecords: 7 })).texts).toEqual(lines);
    expect((await drain(p, null, { ...O, maxBatchBytes: 40, maxLineBytes: 20, chunkBytes: 3 })).texts).toEqual(lines);
  });

  it('checkpointAfter(k) é retomável: a partir dele vêm exatamente os registros k.. com os mesmos lineIds', async () => {
    const p = await file();
    await put(p, 'a\nbb\nccc\ndddd\n');
    const all = await pollLog(p, null, O);
    for (let k = 0; k <= 4; k++) {
      const rest = await pollLog(p, all.checkpointAfter(k), O);
      expect(rest.records.map((r) => r.lineId)).toEqual(all.records.slice(k).map((r) => r.lineId));
    }
  });

  it('opções inválidas são recusadas (lote menor que a linha máxima nunca completaria uma linha)', async () => {
    const p = await file();
    await put(p, 'a\n');
    await expect(pollLog(p, null, { ...O, maxBatchBytes: 10, maxLineBytes: 10 })).rejects.toMatchObject({ code: 'INVALID_OPTION' });
    await expect(pollLog(p, null, { ...O, maxRecords: 0 })).rejects.toMatchObject({ code: 'INVALID_OPTION' });
  });

  it('diretório no lugar do log → NOT_A_FILE; checkpoint de outro log → CHECKPOINT_MISMATCH', async () => {
    const d = await tempDir();
    await expect(pollLog(d, null, O)).rejects.toMatchObject({ code: 'NOT_A_FILE' });
    const p = await file();
    await put(p, 'a\n');
    const cp = (await pollLog(p, null, O)).checkpointAfter(1);
    await expect(pollLog(p, cp, { logicalName: 'outro' })).rejects.toMatchObject({ code: 'CHECKPOINT_MISMATCH' });
  });

  it('linha acima do limite que atravessa leituras: pulada sem buffer, reportada inteira uma única vez', async () => {
    const p = await file();
    await put(p, `a\n${'y'.repeat(300)}`);
    const o = { ...O, maxLineBytes: 64 };
    const r1 = await pollLog(p, null, o);
    const cp1 = r1.checkpointAfter(r1.records.length);
    expect(cp1?.skipping).toEqual({ lineStart: '2' });
    await add(p, `${'y'.repeat(300)}\nb\n`);
    const r2 = await pollLog(p, cp1, o);
    expect(r2.records.map((r) => [r.status, r.byteOffset, r.byteLength])).toEqual([['oversized', '2', 601], ['ok', '603', 2]]);
  });
});

describe('pollLog: truncamento, reescrita e rotação (R4)', () => {
  it('truncado abaixo do offset → lacuna truncated, nova geração do zero, bytes vistos e não lidos contados', async () => {
    const p = await file();
    await put(p, 'um\ndois\ntres-parcial');
    const r1 = await pollLog(p, null, O);
    const cp = r1.checkpointAfter(2);
    await truncate(p, 0);
    await add(p, 'novo\n');
    const r2 = await pollLog(p, cp, O);
    expect(r2.gaps).toEqual([expect.objectContaining({ kind: 'truncated', fromGeneration: 1, toGeneration: 2, fromOffset: '8', bytesLowerBound: '12', exact: false })]);
    expect(r2.records.map((r) => [r.generation, r.text])).toEqual([[2, 'novo']]);
  });

  it('truncado e regravado além do offset (mesmo arquivo, maior que antes) → lacuna rewritten, não continua no meio', async () => {
    const p = await file();
    await put(p, 'antigo-1\nantigo-2\n');
    const cp = (await pollLog(p, null, O)).checkpointAfter(2);
    await truncate(p, 0);
    await add(p, 'novo-conteudo-maior-1\nnovo-conteudo-maior-2\n'); // já passa do offset 18
    const r2 = await pollLog(p, cp, O);
    expect(r2.gaps.map((g) => [g.kind, g.exact])).toEqual([['rewritten', false]]);
    expect(r2.records.map((r) => r.text)).toEqual(['novo-conteudo-maior-1', 'novo-conteudo-maior-2']);
  });

  it('limite declarado: truncado e regravado com bytes idênticos até o offset é indetectável (continua)', async () => {
    const p = await file();
    await put(p, 'cabecalho\nlinha\n');
    const cp = (await pollLog(p, null, O)).checkpointAfter(2);
    await truncate(p, 0);
    await add(p, 'cabecalho\nlinha\nnova\n');
    const r2 = await pollLog(p, cp, O);
    expect(r2.gaps).toEqual([]);
    expect(r2.records.map((r) => r.text)).toEqual(['nova']);
  });

  it('rotação com dados não lidos: o arquivo antigo é achado no caminho de rotação e drenado antes do novo', async () => {
    const d = await tempDir();
    const p = path.join(d, 'synthetic.txt');
    const rotated = path.join(d, 'synthetic.txt.1');
    await put(p, 'velho-1\n');
    const cp = (await pollLog(p, null, O)).checkpointAfter(1);
    await add(p, 'velho-2\nvelho-3-sem-fim');
    await rename(p, rotated);
    await put(p, 'novo-1\n');
    const o = { ...O, rotatedPaths: [rotated] };
    const r = await pollLog(p, cp, o);
    expect(r.gaps.map((g) => [g.kind, g.exact, g.bytesLowerBound])).toEqual([['rotated-drained', true, '0']]);
    expect(r.records.map((x) => [x.generation, x.text, x.unterminated])).toEqual([
      [1, 'velho-2', false],
      [1, 'velho-3-sem-fim', true],
      [2, 'novo-1', false],
    ]);
    // Um checkpoint no meio da drenagem aponta para o arquivo antigo e retoma a drenagem dele.
    const mid = r.checkpointAfter(1);
    const again = await pollLog(p, mid, o);
    expect(again.records.map((x) => x.text)).toEqual(['velho-3-sem-fim', 'novo-1']);
  });

  it('rotação com resto maior que o lote: drenagem em várias leituras, sem perda', async () => {
    const d = await tempDir();
    const p = path.join(d, 'synthetic.txt');
    const rotated = path.join(d, 'old.txt');
    await put(p, 'inicio\n');
    const cp = (await pollLog(p, null, O)).checkpointAfter(1);
    const many = Array.from({ length: 40 }, (_, i) => `v${i}`);
    await add(p, `${many.join('\n')}\n`);
    await rename(p, rotated);
    await put(p, 'n1\n');
    const got = await drain(p, cp, { ...O, rotatedPaths: [rotated], maxRecords: 6 });
    expect(got.texts).toEqual([...many, 'n1']);
    expect(got.gaps).toEqual(['rotated-drained']);
  });

  it('drenagem cuja última linha sem terminador completa o orçamento: o arquivo novo fica para a próxima leitura, rotação reportada uma vez', async () => {
    const d = await tempDir();
    const p = path.join(d, 'synthetic.txt');
    const rotated = path.join(d, 'synthetic.txt.1');
    await put(p, 'v0\n');
    const cp = (await pollLog(p, null, O)).checkpointAfter(1);
    await add(p, 'v1\nv2\nv3-sem-fim');
    await rename(p, rotated);
    await put(p, 'n1\n');
    const o = { ...O, rotatedPaths: [rotated], maxRecords: 3 };
    const r1 = await pollLog(p, cp, o);
    expect(r1.records.map((x) => x.text)).toEqual(['v1', 'v2', 'v3-sem-fim']);
    expect(r1.gaps.map((g) => g.kind)).toEqual(['rotated-drained']);
    expect(r1.more).toBe(true);
    const cp1 = r1.checkpointAfter(3);
    expect(cp1).toMatchObject({ generation: 2, offset: '0' });
    const r2 = await pollLog(p, cp1, o);
    expect(r2.gaps).toEqual([]);
    expect(r2.records.map((x) => [x.generation, x.text])).toEqual([[2, 'n1']]);
  });

  it('rotação sem o arquivo antigo → lacuna rotated-unread com limite inferior e exact=false (nada é escondido)', async () => {
    const d = await tempDir();
    const p = path.join(d, 'synthetic.txt');
    await put(p, 'a\nnao-lida-parcial');
    const cp = (await pollLog(p, null, O)).checkpointAfter(1);
    await rename(p, path.join(d, 'sumiu.txt'));
    await put(p, 'b\n');
    const r = await pollLog(p, cp, O); // nenhum caminho de rotação informado
    expect(r.gaps).toEqual([expect.objectContaining({ kind: 'rotated-unread', bytesLowerBound: '16', exact: false, toGeneration: 2 })]);
    expect(r.records.map((x) => x.text)).toEqual(['b']);
  });

  it('candidato de rotação com o mesmo nome mas outra identidade é ignorado (nada é adivinhado pelo nome)', async () => {
    const d = await tempDir();
    const p = path.join(d, 'synthetic.txt');
    const rotated = path.join(d, 'synthetic.txt.1');
    await put(p, 'a\n');
    const cp = (await pollLog(p, null, O)).checkpointAfter(1);
    await rename(p, path.join(d, 'outro-lugar.txt'));
    await put(rotated, 'a\nimpostor\n'); // mesmo conteúdo inicial, arquivo diferente
    await put(p, 'novo\n');
    const r = await pollLog(p, cp, { ...O, rotatedPaths: [rotated] });
    expect(r.gaps.map((g) => g.kind)).toEqual(['rotated-unread']);
    expect(r.records.map((x) => x.text)).toEqual(['novo']);
  });

  it('caminho de rotação ausente ou diretório é ignorado sem erro', async () => {
    const d = await tempDir();
    const p = path.join(d, 'synthetic.txt');
    await put(p, 'a\n');
    const cp = (await pollLog(p, null, O)).checkpointAfter(1);
    await rename(p, path.join(d, 'x.txt'));
    await put(p, 'b\n');
    await mkdir(path.join(d, 'dir'));
    const r = await pollLog(p, cp, { ...O, rotatedPaths: [path.join(d, 'nao-existe'), path.join(d, 'dir')] });
    expect(r.gaps.map((g) => g.kind)).toEqual(['rotated-unread']);
  });
});
