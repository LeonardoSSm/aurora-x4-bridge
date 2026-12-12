/**
 * C01 — R2: limite de tamanho de token XML antes do parser SAX (issue #3).
 */
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TokenGuard, readSaveSnapshot } from '../src/index.js';
import { C01, makeTmp } from './helpers.js';

const limitErr = (fn: () => void): string | undefined => {
  try {
    fn();
  } catch (e) {
    return (e as { code?: string }).code;
  }
  return undefined;
};

/** Feeds the text to a fresh guard in chunks of `size` characters. */
function feed(max: number, text: string, size = text.length): string | undefined {
  const g = new TokenGuard(max);
  return limitErr(() => {
    for (let i = 0; i < text.length; i += size) g.scan(text.slice(i, i + size));
  });
}

describe('TokenGuard — tokens delimitados como no XML', () => {
  // A token is every character between its opening '<' and its closing '>' (delimiters such as
  // '!--', '--', '![CDATA[', ']]' and '?' included), or a text run between tags.
  const MAX = 100;

  it.each([
    ['tag com atributos', (n: number) => `<a x="${'v'.repeat(n - 7)}"/>`],
    ['texto entre tags', (n: number) => `<a>${'t'.repeat(n)}</a>`],
    ['comentário', (n: number) => `<!--${'c'.repeat(n - 5)}--><a/>`],
    ['CDATA', (n: number) => `<a><![CDATA[${'d'.repeat(n - 10)}]]></a>`],
    ['instrução de processamento', (n: number) => `<?pi ${'p'.repeat(n - 5)}?><a/>`],
  ])('%s: no limite passa, um caractere acima falha', (_name, make) => {
    expect(feed(MAX, make(MAX))).toBeUndefined();
    expect(feed(MAX, make(MAX + 1))).toBe('LIMIT_EXCEEDED');
  });

  // One '>' in the middle: a guard that wrongly ends the token there would see two halves of
  // ~60 characters, each under the limit, and let a 120-character token through.
  const half = 'v'.repeat(60);
  it.each([
    ['">" dentro de valor de atributo', `<a x="${half}>${half}"/>`],
    ["'>' dentro de valor com aspas simples", `<a x='${half}>${half}'/>`],
    ['">" dentro de comentário', `<!--${half}>${half}-->`],
    ['"]>" dentro de CDATA', `<a><![CDATA[${half}]>${half}]]></a>`],
    ['"?>"-like ">" dentro de instrução de processamento', `<?pi ${half}>${half}?>`],
    ['">" dentro do subconjunto interno de uma declaração', `<!DOCTYPE a [<!ENTITY e "${half}">${half}]>`],
  ])('%s não reinicia a contagem (sem desvio do limite)', (_name, text) => {
    expect(feed(100, text)).toBe('LIMIT_EXCEEDED');
  });

  it('estado mantido entre blocos: token partido em pedaços de 1 caractere conta inteiro', () => {
    const text = `<a x="${'v>'.repeat(30)}"/><!--${'-'.repeat(20)}--><b>${'t'.repeat(101)}</b>`;
    expect(feed(100, text, 1)).toBe('LIMIT_EXCEEDED');
    expect(feed(101, text, 1)).toBeUndefined();
    expect(feed(101, text, 7)).toBeUndefined();
  });

  it('muitos "<" sem ">" é linear (sem custo quadrático)', () => {
    const text = '<'.repeat(2_000_000);
    const t0 = performance.now();
    expect(feed(10_000_000, text, 1024 * 1024)).toBeUndefined();
    expect(feed(1_000_000, text, 1024 * 1024)).toBe('LIMIT_EXCEEDED');
    expect(performance.now() - t0).toBeLessThan(2000);
  });
});

describe('TokenGuard integrado ao leitor', () => {
  let tmp: { dir: string; cleanup: () => Promise<void> };
  beforeAll(async () => {
    tmp = await makeTmp();
  });
  afterAll(async () => tmp.cleanup());

  it('atributo gigante → LIMIT_EXCEEDED com maxTokenChars, antes de chegar ao parser', async () => {
    const p = path.join(tmp.dir, 'huge-attr.xml');
    await writeFile(p, `<savegame><info><save name="${'n>'.repeat(5000)}"/></info></savegame>`);
    await expect(readSaveSnapshot(p, { maxTokenChars: 4096 })).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED', details: { maxTokenChars: 4096 } });
    // With the default (1 Mi) the same file is read normally.
    await expect(readSaveSnapshot(p)).resolves.toMatchObject({ kind: 'snapshot' });
  });

  it('fixture C01 (maior token < 300 caracteres) passa com limite apertado', async () => {
    await expect(readSaveSnapshot(C01, { maxTokenChars: 300 })).resolves.toMatchObject({ kind: 'snapshot' });
  });
});
