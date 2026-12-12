import { describe, expect, it } from 'vitest';
import { LineSplitter, type SplitterInit } from '@aurora-x4/log-ingest';
import type { LogRecord } from '@aurora-x4/contracts';

const init = (o: Partial<SplitterInit> = {}): SplitterInit => ({ fileKey: 'k', generation: 1, startOffset: 0n, skippingFrom: null, maxLineBytes: 1024, ...o });

function splitAll(bytes: Buffer, chunk: number, o: Partial<SplitterInit> = {}): { records: LogRecord[]; s: LineSplitter } {
  const s = new LineSplitter(init(o));
  const records: LogRecord[] = [];
  for (let i = 0; i < bytes.length; i += chunk) records.push(...s.push(bytes.subarray(i, i + chunk)));
  return { records, s };
}

describe('LineSplitter (R3: linhas completas, por bytes)', () => {
  it('LF e CRLF são terminadores; CR sozinho é conteúdo; linhas vazias contam', () => {
    const { records, s } = splitAll(Buffer.from('a\nb\r\nc\rd\n\nparcial'), 64);
    expect(records.map((r) => r.text)).toEqual(['a', 'b', 'c\rd', '']);
    expect(records.map((r) => [r.byteOffset, r.byteLength])).toEqual([['0', 2], ['2', 3], ['5', 4], ['9', 1]]);
    expect(s.consumed).toBe(10n); // a linha parcial não é consumida
  });

  it('UTF-8 fragmentado entre chunks: mesmo resultado para qualquer tamanho de chunk (1..9)', () => {
    const text = 'preço€😀\r\nnave Ω\nfim\n';
    const bytes = Buffer.from(text, 'utf8');
    const ref = splitAll(bytes, bytes.length).records;
    expect(ref.map((r) => r.text)).toEqual(['preço€😀', 'nave Ω', 'fim']);
    for (let chunk = 1; chunk <= 9; chunk++) {
      const got = splitAll(bytes, chunk).records;
      expect(got.map((r) => [r.text, r.lineId, r.byteOffset, r.byteLength])).toEqual(ref.map((r) => [r.text, r.lineId, r.byteOffset, r.byteLength]));
    }
  });

  it('CRLF partido entre chunks (\\r num, \\n no outro) continua sendo um terminador', () => {
    const s = new LineSplitter(init());
    expect(s.push(Buffer.from('abc\r'))).toEqual([]);
    const [r] = s.push(Buffer.from('\n'));
    expect(r?.text).toBe('abc');
    expect(r?.byteLength).toBe(5);
  });

  it('bytes inválidos em UTF-8 viram registro invalid-utf8 (sem texto) e a leitura segue', () => {
    const { records } = splitAll(Buffer.concat([Buffer.from('ok\n'), Buffer.from([0xc3, 0x28, 0x0a]), Buffer.from('depois\n')]), 2);
    expect(records.map((r) => [r.status, r.text])).toEqual([['ok', 'ok'], ['invalid-utf8', null], ['ok', 'depois']]);
  });

  it('BOM só é removido da linha no offset 0', () => {
    const { records } = splitAll(Buffer.from('﻿primeira\n﻿segunda\n'), 3);
    expect(records.map((r) => r.text)).toEqual(['primeira', '﻿segunda']);
  });

  it('linha acima do limite: não é acumulada, sai como oversized com o tamanho real e a seguinte é lida', () => {
    const long = 'x'.repeat(5000);
    const { records } = splitAll(Buffer.from(`curta\n${long}\r\ndepois\n`), 7, { maxLineBytes: 100 });
    expect(records.map((r) => [r.status, r.text, r.byteLength])).toEqual([['ok', 'curta', 6], ['oversized', null, 5002], ['ok', 'depois', 7]]);
    expect(records[1]?.endAnchor.length).toBe(64);
  });

  it('linha exatamente no limite é aceita; um byte a mais é oversized (CRLF não conta)', () => {
    const exact = splitAll(Buffer.from(`${'a'.repeat(10)}\r\n${'b'.repeat(11)}\n`), 4, { maxLineBytes: 10 }).records;
    expect(exact.map((r) => r.status)).toEqual(['ok', 'oversized']);
  });

  it('linha oversized ainda sem fim: consumed avança (sem buffer) e skippingFrom guarda o início', () => {
    const s = new LineSplitter(init({ maxLineBytes: 8 }));
    s.push(Buffer.from('ok\n'));
    s.push(Buffer.from('y'.repeat(50)));
    expect(s.skippingFrom).toBe(3n);
    expect(s.consumed).toBe(53n);
    // Retomada a partir do ponto de pulo (outra leitura): a linha termina e é reportada inteira.
    const resumed = new LineSplitter(init({ maxLineBytes: 8, startOffset: 53n, skippingFrom: 3n }));
    const [r] = resumed.push(Buffer.from('yyyy\nz\n'));
    expect(r).toMatchObject({ status: 'oversized', byteOffset: '3', byteLength: 55 });
  });

  it('lineId depende do arquivo, do offset e do conteúdo (identidade física, não semântica)', () => {
    const a = splitAll(Buffer.from('mesma\nmesma\n'), 64).records;
    expect(a[0]?.lineId).not.toBe(a[1]?.lineId); // mesmo texto, offset diferente
    const otherFile = splitAll(Buffer.from('mesma\n'), 64, { fileKey: 'outro' }).records;
    expect(otherFile[0]?.lineId).not.toBe(a[0]?.lineId);
    const changed = splitAll(Buffer.from('mesmo\n'), 64).records;
    expect(changed[0]?.lineId).not.toBe(a[0]?.lineId); // mesmo offset, conteúdo diferente
  });

  it('regressão: o chamador pode reutilizar o buffer de leitura entre chunks (o divisor copia o que retém)', () => {
    const s = new LineSplitter(init());
    const buf = Buffer.alloc(3);
    const out: LogRecord[] = [];
    for (const piece of ['abc', 'de\n', 'fgh', '\n']) {
      buf.write(piece, 'latin1');
      out.push(...s.push(buf.subarray(0, piece.length)));
    }
    expect(out.map((r) => r.text)).toEqual(['abcde', 'fgh']);
  });

  it('finish() entrega a última linha sem terminador marcada como unterminated (arquivo rotacionado)', () => {
    const s = new LineSplitter(init());
    s.push(Buffer.from('a\nsem-fim'));
    const [r] = s.finish();
    expect(r).toMatchObject({ text: 'sem-fim', unterminated: true, byteLength: 7 });
  });
});
