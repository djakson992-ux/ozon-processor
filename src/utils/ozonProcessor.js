import * as XLSX from 'xlsx';

const STORAGE_KEY = 'ozon_price_ref';

// Ключи столбца выручки (поддержка старого и нового формата отчётов Ozon)
const REVENUE_KEYS = new Set([
  'Продажи|Выручка',
  'Продажи|Сумма реализации',
]);

function isRevenueKey(colKey) {
  return REVENUE_KEYS.has(colKey);
}

/**
 * Загрузка справочника цен из localStorage
 */
export function loadPriceRef() {
  const stored = localStorage.getItem(STORAGE_KEY);
  if (!stored) return null;
  try {
    return JSON.parse(stored);
  } catch {
    return null;
  }
}

/**
 * Сохранение справочника цен в localStorage
 */
export function savePriceRef(data) {
  const ref = {
    loadedAt: new Date().toISOString(),
    count: Object.keys(data).length,
    data,
  };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(ref));
  return ref;
}

/**
 * Парсинг справочника цен из workbook SheetJS
 */
export function parsePriceRefFromWorkbook(workbook) {
  const sheetName = workbook.SheetNames[0];
  const worksheet = workbook.Sheets[sheetName];
  const json = XLSX.utils.sheet_to_json(worksheet, { header: 1 });

  const headerRow = json[0] || [];
  let idIdx = findColumnIndex(headerRow, ['id', 'article', 'артикул', 'артикул продавца']);
  let priceIdx = findColumnIndex(headerRow, ['root_price', 'price', 'цена']);
  let oldPriceIdx = findColumnIndex(headerRow, ['root_old_price', 'old_price']);

  const hasHeader = idIdx !== -1 || priceIdx !== -1;
  if (idIdx === -1) idIdx = 0;
  if (priceIdx === -1) priceIdx = 1;
  if (oldPriceIdx === -1) oldPriceIdx = 2;

  const startRow = hasHeader ? 1 : 0;
  const priceMap = {};

  for (let i = startRow; i < json.length; i++) {
    const row = json[i];
    if (!row || row.length < 2) continue;

    const id = row[idIdx];
    const rootPrice = parseNumericValue(row[priceIdx]);
    const rawOldPrice = row[oldPriceIdx];
    const rootOldPrice =
      rawOldPrice !== undefined && rawOldPrice !== null && rawOldPrice !== ''
        ? parseNumericValue(rawOldPrice)
        : null;

    if (id !== undefined && id !== null) {
      const idStr = String(id).trim();
      if (idStr) {
        // Если есть root_old_price > 0, используем его, иначе root_price
        const priceToUse = rootOldPrice !== null && rootOldPrice > 0 ? rootOldPrice : rootPrice;
        if (priceToUse !== null && priceToUse > 0) {
          priceMap[idStr] = priceToUse;
        }
      }
    }
  }

  return priceMap;
}

/**
 * Парсинг файла справочника цен
 * Столбец A (индекс 0) - id
 * Столбец B (индекс 1) - root_price
 * Столбец C (индекс 2) - root_old_price (если есть)
 */
export function parsePriceRefFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      try {
        const data = new Uint8Array(e.target.result);
        const workbook = XLSX.read(data, { type: 'array' });
        resolve(parsePriceRefFromWorkbook(workbook));
      } catch (err) {
        reject(err);
      }
    };
    reader.onerror = reject;
    reader.readAsArrayBuffer(file);
  });
}

/**
 * Парсинг числового значения (поддержка формата "1 234,56" и "1234.56")
 */
function parseNumericValue(value) {
  if (value === undefined || value === null || value === '') return null;

  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }

  if (typeof value === 'string') {
    const normalized = value.replace(/[\s\u00A0]/g, '').replace(',', '.').trim();
    if (!normalized) return null;
    const parsed = parseFloat(normalized);
    return isNaN(parsed) ? null : parsed;
  }

  return null;
}

function findHeaderRowIndex(json) {
  const limit = Math.min(json.length, 15);
  for (let i = 0; i < limit; i++) {
    const row = json[i];
    if (!row || row.length === 0) continue;
    const hasType = findColumnIndex(row, ['Тип начисления', 'Тип', 'type']) !== -1;
    const hasSum = findColumnIndex(row, ['Сумма итого, руб.', 'Сумма итого', 'Сумма', 'sum']) !== -1;
    if (hasType && hasSum) return i;
  }
  return 0;
}

/**
 * Парсинг начислений из workbook SheetJS
 */
export function parseNacisleniyaFromWorkbook(workbook) {
  const nacisleniyaSheet =
    workbook.SheetNames.find(
      (name) =>
        name.toLowerCase().includes('начисления') ||
        name.toLowerCase().includes('nacisleniya')
    ) || workbook.SheetNames[0];

  const worksheet = workbook.Sheets[nacisleniyaSheet];
  const json = XLSX.utils.sheet_to_json(worksheet, { header: 1 });
  if (!json || json.length === 0) return [];

  const headerRowIdx = findHeaderRowIndex(json);
  const headerRow = json[headerRowIdx] || [];
  const colIndex = {
    id: findColumnIndex(headerRow, ['ID начисления', 'ID', 'id']),
    group: findColumnIndex(headerRow, ['Группа услуг', 'Группа', 'group']),
    type: findColumnIndex(headerRow, ['Тип начисления', 'Тип', 'type']),
    article: findColumnIndex(headerRow, ['Артикул', 'article', 'Артикул продавца']),
    quantity: findColumnIndex(headerRow, ['Количество', 'quantity', 'Кол-во']),
    sum: findColumnIndex(headerRow, ['Сумма итого, руб.', 'Сумма итого', 'Сумма', 'sum']),
  };

  if (colIndex.type === -1 || colIndex.sum === -1) {
    throw new Error('Не найдены обязательные столбцы ("Тип начисления" и "Сумма итого, руб.") на листе начислений');
  }

  const getCell = (row, idx) => (idx >= 0 && idx < row.length ? row[idx] : undefined);
  const toTrimmed = (val) => (val !== undefined && val !== null ? String(val).trim() : '');

  const rows = [];
  for (let i = headerRowIdx + 1; i < json.length; i++) {
    const row = json[i];
    if (!row || row.length === 0) continue;

    const id = toTrimmed(getCell(row, colIndex.id));
    const group = toTrimmed(getCell(row, colIndex.group));
    const type = toTrimmed(getCell(row, colIndex.type));
    const article = toTrimmed(getCell(row, colIndex.article));
    const quantity = parseNumericValue(getCell(row, colIndex.quantity)) ?? 0;
    const sum = parseNumericValue(getCell(row, colIndex.sum)) ?? 0;

    // Пропускаем только полностью пустые строки (строки без ID сохраняем для Зоны C)
    if (!id && !group && !type && !article && quantity === 0 && sum === 0) {
      continue;
    }

    rows.push({ id, group, type, article, quantity, sum });
  }

  return rows;
}

/**
 * Парсинг файла начислений
 */
export function parseNacisleniyaFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      try {
        const data = new Uint8Array(e.target.result);
        const workbook = XLSX.read(data, { type: 'array' });
        resolve(parseNacisleniyaFromWorkbook(workbook));
      } catch (err) {
        reject(err);
      }
    };
    reader.onerror = reject;
    reader.readAsArrayBuffer(file);
  });
}

function findColumnIndex(headerRow, variants) {
  for (let i = 0; i < headerRow.length; i++) {
    const cell = String(headerRow[i] || '').trim().toLowerCase();
    for (const variant of variants) {
      if (cell === variant.toLowerCase()) return i;
    }
  }
  return -1;
}

/**
 * Шаг 1: Построение справочника ID → Артикул
 */
export function buildReference(rows) {
  const idArticlesMap = new Map();
  const emptyArticleIds = new Set();

  for (const row of rows) {
    if (!row.id) continue;
    if (row.article) {
      if (!idArticlesMap.has(row.id)) {
        idArticlesMap.set(row.id, new Set());
      }
      idArticlesMap.get(row.id).add(row.article);
    } else {
      emptyArticleIds.add(row.id);
    }
  }

  const result = [];
  const seen = new Set();

  for (const [id, articles] of idArticlesMap) {
    for (const article of articles) {
      const key = `${id}|${article}`;
      if (!seen.has(key)) {
        seen.add(key);
        result.push({ id, article });
      }
    }
  }

  for (const id of emptyArticleIds) {
    if (!idArticlesMap.has(id)) {
      const key = `${id}|`;
      if (!seen.has(key)) {
        seen.add(key);
        result.push({ id, article: '' });
      }
    }
  }

  return result;
}

/**
 * Шаг 2: Определение структуры столбцов
 */
export function buildColumns(rows) {
  const columnsSet = new Map();

  for (const row of rows) {
    // Строки без ID идут в Зону C, не создаём для них пустые колонки в основной таблице
    if (!row.id) continue;
    const key = `${row.group}|${row.type}`;
    if (!columnsSet.has(key)) {
      columnsSet.set(key, { group: row.group, type: row.type });
    }
  }

  const columns = Array.from(columnsSet.values());
  columns.sort((a, b) => {
    const groupCompare = a.group.localeCompare(b.group);
    if (groupCompare !== 0) return groupCompare;
    return a.type.localeCompare(b.type);
  });

  return columns;
}

/**
 * Шаг 3: Построение сводной таблицы
 */
export function buildPivot(pairs, columns, rows) {
  const rowsByIdArticleGroupType = new Map();
  const rowsByIdNoArticleGroupType = new Map();
  const rowsWithoutId = new Map();

  for (const row of rows) {
    if (!row.id) {
      const typeLabel = row.article ? `${row.type} (${row.article})` : row.type;
      const key = `${row.group}|${typeLabel}`;
      if (!rowsWithoutId.has(key)) {
        rowsWithoutId.set(key, []);
      }
      rowsWithoutId.get(key).push(row);
      continue;
    }

    if (row.article) {
      const key = `${row.id}|${row.article}|${row.group}|${row.type}`;
      if (!rowsByIdArticleGroupType.has(key)) {
        rowsByIdArticleGroupType.set(key, []);
      }
      rowsByIdArticleGroupType.get(key).push(row);
    } else {
      const key = `${row.id}|${row.group}|${row.type}`;
      if (!rowsByIdNoArticleGroupType.has(key)) {
        rowsByIdNoArticleGroupType.set(key, []);
      }
      rowsByIdNoArticleGroupType.get(key).push(row);
    }
  }

  // Определяем основную пару (ID+Артикул) для каждого ID, чтобы не дублировать начисления без артикула при нескольких товарах в заказе
  const primaryPairById = new Map();
  for (let i = 0; i < pairs.length; i++) {
    const pair = pairs[i];
    if (!primaryPairById.has(pair.id)) {
      primaryPairById.set(pair.id, i);
    }
    if (pair.article) {
      for (const revKey of REVENUE_KEYS) {
        const revRows = rowsByIdArticleGroupType.get(`${pair.id}|${pair.article}|${revKey}`);
        if (revRows && revRows.some((r) => r.sum !== 0)) {
          const prevIdx = primaryPairById.get(pair.id);
          const prevPair = pairs[prevIdx];
          const prevHasRev = prevPair.article && Array.from(REVENUE_KEYS).some((rk) => {
            const pr = rowsByIdArticleGroupType.get(`${prevPair.id}|${prevPair.article}|${rk}`);
            return pr && pr.some((r) => r.sum !== 0);
          });
          if (!prevHasRev) {
            primaryPairById.set(pair.id, i);
          }
          break;
        }
      }
    }
  }

  const zoneA = [];
  const zoneB = [];
  const zoneC = [];

  for (let i = 0; i < pairs.length; i++) {
    const pair = pairs[i];
    const isPrimaryForId = primaryPairById.get(pair.id) === i;
    const rowData = {
      id: pair.id,
      article: pair.article,
      values: {},
      quantity: 0,
      sumOnRS: 0,
      rootPrice: null,
      rrc: null,
      rrcTotal: null,
      percentOnRS: null,
      percentCosts: null,
    };

    let hasRevenue = false;

    for (const col of columns) {
      const colKey = `${col.group}|${col.type}`;
      let sum = 0;
      let found = false;

      if (pair.article) {
        const keyWithArticle = `${pair.id}|${pair.article}|${col.group}|${col.type}`;
        const matchingRows = rowsByIdArticleGroupType.get(keyWithArticle);
        if (matchingRows) {
          for (const r of matchingRows) {
            sum += r.sum;
            found = true;
            if (isRevenueKey(colKey) && r.quantity) {
              rowData.quantity += r.quantity;
            }
          }
        }
      }

      if (isPrimaryForId) {
        const keyNoArticle = `${pair.id}|${col.group}|${col.type}`;
        const noArticleRows = rowsByIdNoArticleGroupType.get(keyNoArticle);
        if (noArticleRows) {
          for (const r of noArticleRows) {
            sum += r.sum;
            found = true;
            if (isRevenueKey(colKey) && r.quantity) {
              rowData.quantity += r.quantity;
            }
          }
        }
      }

      if (found) {
        rowData.values[colKey] = sum;
        rowData.sumOnRS += sum;
        if (isRevenueKey(colKey) && sum !== 0) {
          hasRevenue = true;
        }
      }
    }

    if (hasRevenue) {
      zoneA.push(rowData);
    } else {
      zoneB.push(rowData);
    }
  }

  for (const [key, matchingRows] of rowsWithoutId) {
    let sum = 0;
    for (const r of matchingRows) {
      sum += r.sum;
    }
    const sepIdx = key.indexOf('|');
    const group = key.slice(0, sepIdx);
    const type = key.slice(sepIdx + 1);
    zoneC.push({ type: group ? `${group} | ${type}` : type, sum });
  }

  return { zoneA, zoneB, zoneC };
}

/**
 * Расчёт РРЦ
 */
export function calculateRRC(rootPrice) {
  if (!rootPrice) return null;
  const rrc = rootPrice * 95;
  return Math.round(rrc * 10) / 10;
}

function getBaseArticle(article) {
  if (!article) return '';
  const underscoreIndex = article.indexOf('_');
  if (underscoreIndex !== -1) {
    return article.substring(0, underscoreIndex);
  }
  return article;
}

function findPriceInRef(article, priceRef) {
  if (!priceRef?.data || !article) return null;
  
  if (priceRef.data[article] !== undefined) {
    return priceRef.data[article];
  }
  
  const baseArticle = getBaseArticle(article);
  if (baseArticle && baseArticle !== article && priceRef.data[baseArticle] !== undefined) {
    return priceRef.data[baseArticle];
  }
  
  return null;
}

/**
 * Шаг 4: Расчёт итоговых показателей
 */
export function calcTotals(zoneA, zoneB, zoneC, columns, priceRef) {
  let totalToListA = 0;
  let totalToListB = 0;
  let totalToListC = 0;
  let totalByRRC = 0;

  const processRow = (row) => {
    row.sumOnRS = row.sumOnRS || 0;

    const rootPrice = findPriceInRef(row.article, priceRef);
    const rrc = calculateRRC(rootPrice);
    row.rootPrice = rootPrice;
    row.rrc = rrc;

    const rrcTotal = rrc && row.quantity ? rrc * row.quantity : null;
    row.rrcTotal = rrcTotal;

    if (rrcTotal && rrcTotal !== 0) {
      row.percentOnRS = row.sumOnRS / rrcTotal;
    } else {
      row.percentOnRS = null;
    }

    if (row.percentOnRS !== null) {
      row.percentCosts = row.percentOnRS - 1;
    } else {
      row.percentCosts = null;
    }

    return { sumOnRS: row.sumOnRS, rrcTotal };
  };

  for (const row of zoneA) {
    const { sumOnRS, rrcTotal } = processRow(row);
    totalToListA += sumOnRS;
    if (rrcTotal) totalByRRC += rrcTotal;
  }

  for (const row of zoneB) {
    const { sumOnRS } = processRow(row);
    totalToListB += sumOnRS;
  }

  for (const item of zoneC) {
    totalToListC += item.sum;
  }

  const totalToList = totalToListA + totalToListB + totalToListC;
  const percentOnRS = totalByRRC ? totalToList / totalByRRC : null;
  const percentCosts = percentOnRS !== null ? percentOnRS - 1 : null;
  const totalWithoutB = totalToListA + totalToListC;
  const percentWithoutB = totalByRRC ? totalWithoutB / totalByRRC : null;

  return {
    totalToList,
    totalByRRC,
    percentOnRS,
    percentCosts,
    totalWithoutB,
    percentWithoutB,
    totalToListA,
    totalToListB,
    totalToListC,
  };
}

export function formatNumber(value, options = {}) {
  if (value === null || value === undefined || value === '') return '';
  if (isNaN(value)) return '';
  
  const {
    isPercent = false,
    decimals = 2,
  } = options;

  if (isPercent) {
    return (value * 100).toFixed(1) + '%';
  }

  return value.toLocaleString('ru-RU', {
    minimumFractionDigits: 0,
    maximumFractionDigits: decimals,
  });
}
