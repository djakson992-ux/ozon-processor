import { describe, it, expect } from 'vitest';
import * as XLSX from 'xlsx';
import {
  calculateRRC,
  buildReference,
  buildColumns,
  buildPivot,
  calcTotals,
  formatNumber,
  parseNacisleniyaFromWorkbook,
  parsePriceRefFromWorkbook,
} from './ozonProcessor';
import { sanitizeCellValue } from './exportXlsx';

describe('Ozon Processor Core Engine', () => {
  describe('calculateRRC', () => {
    it('should correctly calculate RRC from rootPrice', () => {
      const result = calculateRRC(10);
      expect(result).toBe(950);
    });

    it('should return null for empty or zero rootPrice', () => {
      expect(calculateRRC(null)).toBeNull();
      expect(calculateRRC(undefined)).toBeNull();
      expect(calculateRRC(0)).toBeNull();
    });

    it('should round correctly for floating numbers', () => {
      expect(calculateRRC(10.55)).toBe(1002.3);
    });
  });

  describe('buildReference', () => {
    it('should create unique ID + Article pairs and deduplicate', () => {
      const rows = [
        { id: '101', article: 'ART-A', group: 'Продажи', type: 'Выручка', quantity: 1, sum: 100 },
        { id: '101', article: 'ART-A', group: 'Услуги', type: 'Эквайринг', quantity: 0, sum: -5 },
        { id: '102', article: 'ART-B', group: 'Продажи', type: 'Выручка', quantity: 2, sum: 200 },
        { id: '103', article: '', group: 'Прочие', type: 'Сбор', quantity: 0, sum: -50 },
      ];

      const reference = buildReference(rows);
      expect(reference).toHaveLength(3);
      expect(reference).toContainEqual({ id: '101', article: 'ART-A' });
      expect(reference).toContainEqual({ id: '102', article: 'ART-B' });
      expect(reference).toContainEqual({ id: '103', article: '' });
    });

    it('should not add duplicate empty article if ID already exists with article', () => {
      const rows = [
        { id: '101', article: 'ART-A', group: 'Продажи', type: 'Выручка', quantity: 1, sum: 100 },
        { id: '101', article: '', group: 'Услуги', type: 'Эквайринг', quantity: 0, sum: -5 },
      ];

      const reference = buildReference(rows);
      expect(reference).toHaveLength(1);
      expect(reference[0]).toEqual({ id: '101', article: 'ART-A' });
    });
  });

  describe('buildColumns', () => {
    it('should extract unique sorted column definitions', () => {
      const rows = [
        { id: '1', article: 'A', group: 'Услуги', type: 'Логистика', quantity: 0, sum: -10 },
        { id: '1', article: 'A', group: 'Продажи', type: 'Выручка', quantity: 1, sum: 100 },
        { id: '2', article: 'B', group: 'Продажи', type: 'Выручка', quantity: 1, sum: 200 },
      ];

      const columns = buildColumns(rows);
      expect(columns).toHaveLength(2);
      expect(columns[0]).toEqual({ group: 'Продажи', type: 'Выручка' });
      expect(columns[1]).toEqual({ group: 'Услуги', type: 'Логистика' });
    });
  });

  describe('buildPivot and calcTotals', () => {
    it('should separate into Zone A (with revenue) and Zone B (without revenue)', () => {
      const rows = [
        { id: '101', article: 'ART-1', group: 'Продажи', type: 'Выручка', quantity: 2, sum: 1000 },
        { id: '101', article: 'ART-1', group: 'Услуги', type: 'Логистика', quantity: 0, sum: -200 },
        { id: '102', article: 'ART-2', group: 'Услуги', type: 'Логистика', quantity: 0, sum: -150 },
      ];

      const pairs = buildReference(rows);
      const columns = buildColumns(rows);
      const { zoneA, zoneB, zoneC } = buildPivot(pairs, columns, rows);

      expect(zoneA).toHaveLength(1);
      expect(zoneA[0].id).toBe('101');
      expect(zoneA[0].sumOnRS).toBe(800);
      expect(zoneA[0].quantity).toBe(2);

      expect(zoneB).toHaveLength(1);
      expect(zoneB[0].id).toBe('102');
      expect(zoneB[0].sumOnRS).toBe(-150);

      expect(zoneC).toHaveLength(0);

      const priceRef = {
        data: {
          'ART-1': 10,
        },
      };

      const totals = calcTotals(zoneA, zoneB, zoneC, columns, priceRef);
      expect(totals.totalToListA).toBe(800);
      expect(totals.totalToListB).toBe(-150);
      expect(totals.totalToList).toBe(650);
      expect(totals.totalByRRC).toBe(950 * 2);
      expect(totals.percentOnRS).toBeCloseTo(650 / 1900, 4);
    });

    it('should safely handle empty price catalog without NaN', () => {
      const zoneA = [{ id: '1', article: 'A', values: {}, quantity: 1, sumOnRS: 100 }];
      const zoneB = [];
      const zoneC = [];
      const columns = [{ group: 'Продажи', type: 'Выручка' }];
      const priceRef = null;

      const totals = calcTotals(zoneA, zoneB, zoneC, columns, priceRef);
      expect(totals.totalByRRC).toBe(0);
      expect(totals.percentOnRS).toBeNull();
      expect(totals.percentCosts).toBeNull();
      expect(totals.totalToList).toBe(100);
    });

    it('should recognize new Ozon format with "Сумма реализации" and Zone C rows without ID', () => {
      const wb = XLSX.utils.book_new();
      const ws = XLSX.utils.aoa_to_sheet([
        ['ID начисления', 'Группа услуг', 'Тип начисления', 'Артикул', 'Количество', 'Сумма итого, руб.'],
        ['26304774-0242-2', 'Продажи', 'Сумма реализации', '15090', 2, 3321.9],
        ['26304774-0242-2', 'Услуги маркетплейса и штрафы', 'Логистика', '15090', 2, -210],
        ['26304774-0242-2', 'Прочие начисления', 'Перечисление за доставку от покупателя', '', 0, 500],
        ['', 'Услуги маркетплейса и штрафы', 'Размещение на складе', '', 0, '-296,25'],
        ['', 'Услуги маркетплейса и штрафы', 'Доставка отгрузки до СЦ', '', 0, -2546.64],
      ]);
      XLSX.utils.book_append_sheet(wb, ws, 'Начисления');

      const rows = parseNacisleniyaFromWorkbook(wb);
      expect(rows).toHaveLength(5);

      const pairs = buildReference(rows);
      expect(pairs).toEqual([{ id: '26304774-0242-2', article: '15090' }]);

      const columns = buildColumns(rows);
      // Zone C only columns should not pollute main table columns
      expect(columns.some((c) => c.type === 'Размещение на складе')).toBe(false);

      const { zoneA, zoneB, zoneC } = buildPivot(pairs, columns, rows);
      expect(zoneA).toHaveLength(1);
      expect(zoneB).toHaveLength(0);
      expect(zoneC).toHaveLength(2);
      expect(zoneA[0].quantity).toBe(2);
      expect(zoneA[0].sumOnRS).toBeCloseTo(3611.9, 2);

      const priceWb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(priceWb, XLSX.utils.aoa_to_sheet([
        ['id', 'root_price'],
        ['15090', '17'],
      ]), 'export');
      const priceMap = parsePriceRefFromWorkbook(priceWb);
      const totals = calcTotals(zoneA, zoneB, zoneC, columns, { data: priceMap });

      expect(totals.totalByRRC).toBe(1615 * 2);
      expect(totals.totalToListC).toBeCloseTo(-2842.89, 2);
      expect(totals.totalToList).toBeCloseTo(3611.9 - 2842.89, 2);
    });

    it('should not double-count no-article fees on multi-article orders', () => {
      const rows = [
        { id: 'ORD-1', article: 'ART-1', group: 'Продажи', type: 'Сумма реализации', quantity: 1, sum: 1000 },
        { id: 'ORD-1', article: 'ART-2', group: 'Продажи', type: 'Сумма реализации', quantity: 1, sum: 2000 },
        { id: 'ORD-1', article: '', group: 'Прочие начисления', type: 'Перечисление за доставку от покупателя', quantity: 0, sum: 300 },
      ];

      const pairs = buildReference(rows);
      const columns = buildColumns(rows);
      const { zoneA, zoneB, zoneC } = buildPivot(pairs, columns, rows);

      expect(zoneA).toHaveLength(2);
      expect(zoneB).toHaveLength(0);
      expect(zoneC).toHaveLength(0);
      const total = zoneA.reduce((acc, r) => acc + r.sumOnRS, 0);
      expect(total).toBe(3300);
    });
  });

  describe('Security and Sanitization (CWE-1236)', () => {
    it('should escape strings starting with formula characters', () => {
      expect(sanitizeCellValue('=cmd|/c calc')).toBe("'=cmd|/c calc");
      expect(sanitizeCellValue('+12345')).toBe("'+12345");
      expect(sanitizeCellValue('-dangerous')).toBe("'-dangerous");
      expect(sanitizeCellValue('@SUM(A1:B1)')).toBe("'@SUM(A1:B1)");
      expect(sanitizeCellValue('SafeArticle123')).toBe('SafeArticle123');
      expect(sanitizeCellValue(12345)).toBe(12345);
      expect(sanitizeCellValue(null)).toBe('');
    });
  });

  describe('formatNumber', () => {
    it('should format percentage correctly', () => {
      expect(formatNumber(0.125, { isPercent: true })).toBe('12.5%');
      expect(formatNumber(-0.052, { isPercent: true })).toBe('-5.2%');
    });

    it('should handle invalid or empty values gracefully', () => {
      expect(formatNumber(null)).toBe('');
      expect(formatNumber(undefined)).toBe('');
      expect(formatNumber(NaN)).toBe('');
    });
  });
});
