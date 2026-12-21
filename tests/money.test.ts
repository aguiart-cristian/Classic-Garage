import { describe, expect, it } from 'vitest';
import {
  addMonths,
  assertCents,
  centsToReais,
  formatBRL,
  maintenanceTotalCents,
  parseBRL,
  reaisToCents,
  sumCents,
} from '../src/lib/utils';

describe('Cálculos e formatação monetária em centavos inteiros', () => {
  it('parseBRL converte formatos pt-BR e EN para centavos inteiros exatos', () => {
    expect(parseBRL('0')).toBe(0);
    expect(parseBRL('0,00')).toBe(0);
    expect(parseBRL('0,01')).toBe(1);
    expect(parseBRL('10,5')).toBe(1050);
    expect(parseBRL('19,99')).toBe(1999);
    expect(parseBRL('1.234,56')).toBe(123456);
    expect(parseBRL('R$ 1.234')).toBe(123400);
    expect(parseBRL('18.500,99')).toBe(1850099);
    expect(parseBRL('1234.56')).toBe(123456);
    expect(parseBRL('1,234.56')).toBe(123456);
    expect(parseBRL('12.5')).toBe(1250);
    expect(parseBRL('1.234.567')).toBe(123456700);
  });

  it('parseBRL rejeita negativos por padrão e formatos inválidos/ambíguos', () => {
    expect(parseBRL('')).toBeNull();
    expect(parseBRL('   ')).toBeNull();
    expect(parseBRL('abc')).toBeNull();
    expect(parseBRL('-10,00')).toBeNull();
    expect(parseBRL('-10,00', { allowNegative: true })).toBe(-1000);
    expect(parseBRL('12,345')).toBeNull();
    expect(parseBRL('1,2,3')).toBeNull();
    expect(parseBRL('1,234')).toBeNull();
    expect(parseBRL('12..34')).toBeNull();
  });

  it('reaisToCents e centsToReais evitam imprecisão de ponto flutuante', () => {
    expect(reaisToCents(19.99)).toBe(1999);
    expect(reaisToCents(1.005)).toBe(101);
    expect(reaisToCents(0)).toBe(0);
    expect(reaisToCents(-0)).toBe(0);
    expect(reaisToCents(null)).toBeNull();
    expect(reaisToCents(undefined)).toBeNull();
    expect(() => reaisToCents(Number.NaN)).toThrow();
    expect(() => reaisToCents(Number.POSITIVE_INFINITY)).toThrow();
    expect(centsToReais(123456)).toBe(1234.56);
    expect(centsToReais(null)).toBeNull();
  });

  it('assertCents valida inteiros seguros e não negativos', () => {
    expect(assertCents(0)).toBe(0);
    expect(assertCents(25000)).toBe(25000);
    expect(assertCents(null)).toBeNull();
    expect(() => assertCents(null, 'Gasto', { required: true })).toThrow(/informe/i);
    expect(() => assertCents(12.34, 'Gasto')).toThrow(/centavos inteiros/i);
    expect(() => assertCents(-1, 'Gasto')).toThrow(/negativo/i);
    expect(assertCents(-500, 'Ajuste', { allowNegative: true })).toBe(-500);
  });

  it('sumCents soma com precisão exata (sem erro 0.1 + 0.2)', () => {
    const a = parseBRL('0,10');
    const b = parseBRL('0,20');
    expect(sumCents([a, b])).toBe(30);
    expect(sumCents([null, undefined, 1999, 1])).toBe(2000);
    expect(sumCents([])).toBe(0);
    expect(() => sumCents([10.5])).toThrow(/centavos inteiros/i);
    expect(() => sumCents([Number.MAX_SAFE_INTEGER, 1])).toThrow(/limite/i);
  });

  it('formatBRL formata centavos em Real brasileiro', () => {
    const nbsp = /\u00a0/g;
    expect(formatBRL(0).replace(nbsp, ' ')).toBe('R$ 0,00');
    expect(formatBRL(123456).replace(nbsp, ' ')).toBe('R$ 1.234,56');
    expect(formatBRL(123456, true).replace(nbsp, ' ')).toBe('R$ 1.235');
    expect(formatBRL(null)).toBe('—');
    expect(formatBRL(undefined)).toBe('—');
  });

  it('maintenanceTotalCents usa peças + mão de obra como fonte da verdade', () => {
    expect(maintenanceTotalCents({ partsCost: 15000, laborCost: 8050, totalCost: 999 })).toBe(23050);
    expect(maintenanceTotalCents({ partsCost: 15000, laborCost: null, totalCost: null })).toBe(15000);
    expect(maintenanceTotalCents({ partsCost: null, laborCost: null, totalCost: 12000 })).toBe(12000);
    expect(maintenanceTotalCents({ partsCost: null, laborCost: null, totalCost: null })).toBeNull();
  });

  it('addMonths preserva o fim do mês corretamente', () => {
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
    expect(addMonths('2024-01-31', 1)).toBe('2024-02-29');
    expect(addMonths('2026-03-31', 1)).toBe('2026-04-30');
    expect(addMonths('2026-10-15', 3)).toBe('2027-01-15');
    expect(addMonths('', 1)).toBe('');
  });
});
