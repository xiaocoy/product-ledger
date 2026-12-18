import XLSX from 'xlsx';
import { AppError, DEFAULT_YEAR, MAX_RECORDS, parseMoneyCents, validateDateString, validateProduct } from './store.mjs';

const columns = {
  添加时间: 'addedDate',
  品牌: 'brand',
  款式: 'style',
  货号: 'sku',
  尺码: 'size',
  进价: 'purchaseCents',
  返利: 'rebateCents',
  售价: 'saleCents',
  运费: 'shippingCents',
};
const textKeys = new Set(['brand', 'style', 'sku', 'size']);

function cellValue(worksheet, row, col) {
  const address = XLSX.utils.encode_cell({ r: row, c: col });
  const cell = worksheet[address];
  if (!cell) return null;
  if (cell.t === 'e') throw new AppError(`Excel 第 ${row + 1} 行 ${address} 存在公式错误，无法导入`);
  return cell.v ?? null;
}

function parseOptionalDate(value, row) {
  if (value === null || value === undefined) return undefined;
  const text = String(value).trim();
  if (!text) return undefined;
  return validateDateString(text, `Excel 第 ${row} 行的添加时间`);
}

export function readExcel(buffer) {
  let workbook;
  try { workbook = XLSX.read(buffer, { type: 'buffer' }); }
  catch { throw new AppError('无法读取 Excel 文件，请选择有效的 .xlsx 文件'); }
  const sheetName = workbook.SheetNames[0];
  if (!sheetName) throw new AppError('Excel 没有工作表');
  const worksheet = workbook.Sheets[sheetName];
  if (!worksheet?.['!ref']) throw new AppError('Excel 为空或记录数量超过支持上限');

  // Collect only rows that actually contain a cell object to avoid allocating
  // millions of empty rows when a column has sheet-wide formatting.
  const rowIndices = new Set();
  let maxCol = -1;
  for (const key of Object.keys(worksheet)) {
    if (key.startsWith('!')) continue;
    const decoded = XLSX.utils.decode_cell(key);
    if (decoded.r === 0) maxCol = Math.max(maxCol, decoded.c);
    else rowIndices.add(decoded.r);
  }
  if (maxCol < 0) throw new AppError('Excel 为空或记录数量超过支持上限');

  const header = [];
  for (let col = 0; col <= maxCol; col++) {
    header.push(String(cellValue(worksheet, 0, col) ?? '').trim());
  }
  for (const label of ['品牌', '款式', '进价']) {
    if (!header.includes(label)) throw new AppError(`Excel 表头缺少“${label}”列，请使用商品账单格式`);
  }
  const mappedCols = [];
  const recognized = new Set();
  for (let col = 0; col < header.length; col++) {
    const key = columns[header[col]];
    if (!key) continue;
    if (recognized.has(key)) throw new AppError('Excel 存在重复的商品字段列');
    recognized.add(key);
    mappedCols.push({ col, key, label: header[col] });
  }

  const sortedRows = [...rowIndices].sort((a, b) => a - b);
  const products = [];
  for (const row of sortedRows) {
    let hasData = false;
    for (const { col } of mappedCols) {
      const val = cellValue(worksheet, row, col);
      if (val !== null && val !== undefined && String(val).trim() !== '') { hasData = true; break; }
    }
    if (!hasData) continue;
    if (products.length >= MAX_RECORDS) throw new AppError('Excel 为空或记录数量超过支持上限');
    const product = { brand: '', style: '', sku: '', size: '', purchaseCents: null, rebateCents: null, saleCents: null, shippingCents: null, status: 'unsold' };
    for (const { col, key, label } of mappedCols) {
      const value = cellValue(worksheet, row, col);
      if (key === 'addedDate') {
        const parsedDate = parseOptionalDate(value, row + 1);
        if (parsedDate !== undefined) product.addedDate = parsedDate;
      } else if (textKeys.has(key)) {
        product[key] = String(value ?? '').trim();
      } else {
        product[key] = parseMoneyCents(value, `Excel 第 ${row + 1} 行的${label}`);
      }
    }
    products.push(validateProduct(product, { requireInfo: false }));
  }
  if (!products.length) throw new AppError('Excel 中没有可导入的商品');
  return products;
}

export function exportExcel(products, extras = {}) {
  const platformLabels = { dewu: '得物', xianyu: '闲鱼' };
  const headers = ['添加时间', '序号', '品牌', '款式', '货号', '尺码', '进价', '返利', '净成本', '售价', '运费', '出售状态', '销售平台', '利润', 'ROI', '账单年份'];
  const money = cents => cents === null ? null : cents / 100;
  const rows = products.map((product, index) => [product.addedDate ?? '', index + 1, product.brand, product.style, product.sku, product.size,
    money(product.purchaseCents), money(product.rebateCents), money(product.netCostCents), money(product.saleCents), money(product.shippingCents),
    product.status === 'sold' ? '已出售' : '未出售', product.status === 'sold' ? (platformLabels[product.salePlatform] || '得物') : null,
    money(product.profitCents), product.roi ?? null, product.ledgerYear ?? extras.ledgerYear ?? DEFAULT_YEAR]);
  const worksheet = XLSX.utils.aoa_to_sheet([headers, ...rows]);
  worksheet['!cols'] = [{ wch: 13 }, { wch: 8 }, { wch: 12 }, { wch: 20 }, { wch: 22 }, { wch: 10 }, ...Array.from({ length: 5 }, () => ({ wch: 14 })), { wch: 12 }, { wch: 12 }, { wch: 14 }, { wch: 12 }, { wch: 12 }];
  for (let row = 1; row <= products.length; row++) {
    for (const col of [6, 7, 8, 9, 10, 13]) {
      const cell = worksheet[XLSX.utils.encode_cell({ r: row, c: col })];
      if (cell) cell.z = '#,##0.00';
    }
    const roiCell = worksheet[XLSX.utils.encode_cell({ r: row, c: 14 })];
    if (roiCell) roiCell.z = '0.00%';
  }
  worksheet['!autofilter'] = { ref: `A1:P${products.length + 1}` };
  const workbook = XLSX.utils.book_new();
  workbook.Props = { Title: `${extras.ledgerYear ?? products[0]?.ledgerYear ?? DEFAULT_YEAR} 年商品账单` };
  XLSX.utils.book_append_sheet(workbook, worksheet, '商品明细');
  for (const [key, name, title] of [['extraIncome', '额外收入', '收入事项'], ['unexpectedLoss', '意外损失', '损失事项']]) {
    const entries = extras[key] || [];
    const sheet = XLSX.utils.aoa_to_sheet([
      ['序号', '日期', title, '金额（元）', '备注', '账单年份'],
      ...entries.map((entry, index) => [index + 1, entry.date, entry.title, entry.amountCents / 100, entry.note, entry.ledgerYear ?? extras.ledgerYear ?? DEFAULT_YEAR]),
    ]);
    sheet['!cols'] = [{ wch: 8 }, { wch: 14 }, { wch: 26 }, { wch: 16 }, { wch: 40 }, { wch: 12 }];
    for (let row = 1; row <= entries.length; row++) {
      const cell = sheet[XLSX.utils.encode_cell({ r: row, c: 3 })];
      if (cell) cell.z = '#,##0.00';
    }
    sheet['!autofilter'] = { ref: `A1:F${entries.length + 1}` };
    XLSX.utils.book_append_sheet(workbook, sheet, name);
  }
  return XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });
}
