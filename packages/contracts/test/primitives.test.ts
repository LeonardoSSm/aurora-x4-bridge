import { describe, expect, it } from 'vitest';
import { isInt64String, normalizeX4Id, parseMoneyCents, toGameTimeMs, toInt64String } from '../src/index.js';

describe('int64 como string decimal', () => {
  it('aceita limites exatos e rejeita estouro', () => {
    expect(toInt64String('9223372036854775807')).toBe('9223372036854775807');
    expect(toInt64String('-9223372036854775808')).toBe('-9223372036854775808');
    expect(toInt64String('9223372036854775808')).toBeNull();
    expect(toInt64String('007')).toBe('7');
    expect(isInt64String('007')).toBe(false);
    expect(isInt64String('-0')).toBe(false);
  });

  it('valor acima de 2^53 é preservado sem arredondamento', () => {
    const big = '9007199254740993'; // 2^53 + 1: Number() would round it
    expect(String(Number(big))).not.toBe(big);
    expect(toInt64String(big)).toBe(big);
  });
});

describe('dinheiro em centavos inteiros', () => {
  it('rejeita decimais, expoentes e vazio', () => {
    expect(parseMoneyCents('17493046')).toBe('17493046');
    expect(parseMoneyCents('-250')).toBe('-250');
    for (const bad of ['12.5', '1e3', '', ' ', '0x10', 'NaN', '1,000']) expect(parseMoneyCents(bad)).toBeNull();
  });
});

describe('ids X4 de 64 bits', () => {
  it('normaliza a forma do save "[0x...]" para decimal sem sinal', () => {
    expect(normalizeX4Id('[0x25d7f]')).toBe('155007');
    expect(normalizeX4Id('[0xffffffffffffffff]')).toBe('18446744073709551615');
    expect(normalizeX4Id('155007')).toBe('155007');
    expect(normalizeX4Id(155007)).toBe('155007');
    expect(normalizeX4Id(155007n)).toBe('155007');
  });

  it('0 significa "sem objeto" (null); entradas inválidas ou com perda de precisão são recusadas', () => {
    expect(normalizeX4Id(0)).toBeNull();
    expect(normalizeX4Id('[0x0]')).toBeNull();
    expect(normalizeX4Id(2 ** 53 + 2)).toBeUndefined();
    expect(normalizeX4Id(1.5)).toBeUndefined();
    expect(normalizeX4Id('[0x10000000000000000]')).toBeUndefined();
    expect(normalizeX4Id('abc')).toBeUndefined();
    expect(normalizeX4Id(-1)).toBeUndefined();
  });
});

describe('gameTime em milissegundos inteiros', () => {
  it('converte texto decimal sem ponto flutuante', () => {
    expect(toGameTimeMs('29205.477')).toBe('29205477');
    expect(toGameTimeMs('116882.812')).toBe('116882812');
    expect(toGameTimeMs('5')).toBe('5000');
    expect(toGameTimeMs('1.5')).toBe('1500');
    expect(toGameTimeMs('1.0005')).toBe('1001');
    expect(toGameTimeMs('1.0004999')).toBe('1000');
    expect(toGameTimeMs('-1')).toBeNull();
    expect(toGameTimeMs('1e3')).toBeNull();
  });

  it('converte double do Lua para o ms mais próximo', () => {
    expect(toGameTimeMs(29205.477)).toBe('29205477');
    expect(toGameTimeMs(29205.476999999)).toBe('29205477');
    expect(toGameTimeMs(Number.NaN)).toBeNull();
  });
});
