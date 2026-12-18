import crypto from 'node:crypto';
import path from 'node:path';
import XLSX from 'xlsx';
import { AppError, MAX_CENTS, MAX_RECORDS, parseMoneyCents } from './store.mjs';

const sheets = [
  { sheet: 'Sheet1', ledgerYear: 2024, rebate: 7, shipping: 8, profit: 6, final: 9, status: 10, remark: 11,
    headers: ['商品信息', '尺码', '品牌', '款式', '购买价格', '得物出售价格', '利润', '返利', '邮费', '最终收入', '售出情况', '备注'] },
  { sheet: 'Sheet2', ledgerYear: 2025, rebate: 6, shipping: 7, profit: null, final: 8, status: null, remark: 9,
    headers: ['商品信息', '尺码', '品牌', '款式', '购买价格', '得物出售价格', '返利', '邮费', '最终收入', '备注'] },
];
const moneyKeys = ['purchaseCents', 'rebateCents', 'saleCents', 'shippingCents'];
const expenseLabels = { 袋子: '包装袋', 拼包: '包装', 包: '包装', 拼盒: '包装盒', 盒: '包装盒', 退货: '退货费用', 换货: '换货费用', 运费: '额外运费', 取回: '取回费用' };

function text(value) { return value === null || value === undefined ? '' : String(value).trim(); }

function cents(value, location, options) {
  return parseMoneyCents(value, location, options);
}

function sourceCell(worksheet, row, column) {
  if (column === null) return { address: null, value: null, formula: null };
  const address = XLSX.utils.encode_cell({ r: row, c: column });
  const cell = worksheet[address];
  if (cell?.t === 'e') throw new AppError(`${address} 存在 Excel 公式错误，无法导入`);
  return { address, value: cell?.v ?? null, formula: cell?.f ?? null };
}

function parseRemark(remark, location) {
  const adjustments = [];
  // Match only named, confirmed categories. Order numbers and product versions
  // are preserved as source text rather than interpreted as money.
  const pattern = /(客户退货平台补|平台补|袋子|拼包|拼盒|退货|换货|运费|取回|包|盒)\s*(\d+(?:\.\d+)?)(?:\s*(?:元|块))?/gu;
  for (const match of remark.matchAll(pattern)) {
    const amountCents = cents(match[2], `${location} 备注中的“${match[0]}”`);
    if (amountCents === 0) continue;
    const income = match[1].includes('平台补');
    adjustments.push({ kind: income ? 'income' : 'loss', category: income ? '平台补偿' : expenseLabels[match[1]], amountCents, matchedText: match[0] });
  }
  return adjustments;
}

function aggregate(products, incomes, losses) {
  const sold = products.filter(product => product.status === 'sold');
  const sum = (rows, key) => rows.reduce((total, row) => total + BigInt(row[key] ?? 0), 0n);
  const totals = {
    purchaseCents: sum(products, 'purchaseCents'), rebateCents: sum(products, 'rebateCents'),
    salesCents: sum(sold, 'saleCents'), shippingCents: sum(sold, 'shippingCents'),
    salesProfitCents: sum(sold, 'profitCents'),
    inventoryCents: sum(products.filter(product => product.status === 'unsold'), 'purchaseCents'),
    extraIncomeCents: sum(incomes, 'amountCents'), unexpectedLossCents: sum(losses, 'amountCents'),
    totalProfitCents: sum(sold, 'profitCents') + sum(incomes, 'amountCents') - sum(losses, 'amountCents'),
  };
  return Object.fromEntries(Object.entries(totals).map(([key, value]) => {
    if (value > BigInt(Number.MAX_SAFE_INTEGER) || value < BigInt(Number.MIN_SAFE_INTEGER)) throw new AppError('历史汇总金额超过支持范围');
    return [key, Number(value)];
  }));
}

export function readHistoryWorkbook(buffer, fileName = '得物货款.xlsx') {
  if (!(Buffer.isBuffer(buffer) || buffer instanceof Uint8Array) || !buffer.length) throw new AppError('历史 Excel 文件为空或格式不正确');
  const bytes = Buffer.from(buffer);
  const cleanFileName = path.basename(String(fileName).replace(/\\/g, '/')) || '得物货款.xlsx';
  const fileHash = crypto.createHash('sha256').update(bytes).digest('hex');
  let workbook;
  try { workbook = XLSX.read(bytes, { type: 'buffer', cellFormula: true }); }
  catch { throw new AppError('无法读取历史 Excel 文件，请选择有效的 .xlsx 文件'); }
  const products = [], extraIncome = [], unexpectedLoss = [], yearAudit = [];
  for (const config of sheets) {
    const worksheet = workbook.Sheets[config.sheet];
    if (!worksheet?.['!ref']) throw new AppError(`历史 Excel 缺少 ${config.sheet} 工作表`);
    const range = XLSX.utils.decode_range(worksheet['!ref']);
    if (range.e.r > MAX_RECORDS) throw new AppError(`${config.sheet} 记录数量超过支持上限`);
    for (let column = 0; column < config.headers.length; column++) {
      if (text(sourceCell(worksheet, 0, column).value) !== config.headers[column]) throw new AppError(`${config.sheet} 表头 ${XLSX.utils.encode_col(column)}1 应为“${config.headers[column]}”`);
    }
    const start = { products: products.length, income: extraIncome.length, loss: unexpectedLoss.length };
    let explicitSoldCount = 0, inferredSoldCount = 0, ignoredRemarkCount = 0;
    const unclassifiedRemarks = [];
    for (let row = 1; row <= range.e.r; row++) {
      const cells = Object.fromEntries(Object.entries({ sku: 0, size: 1, brand: 2, style: 3, purchase: 4, sale: 5,
        rebate: config.rebate, shipping: config.shipping, profit: config.profit, finalIncome: config.final,
        status: config.status, remark: config.remark }).map(([key, column]) => [key, sourceCell(worksheet, row, column)]));
      if (!['sku', 'size', 'brand', 'style', 'purchase', 'sale', 'rebate', 'shipping'].some(key => text(cells[key].value) !== '')) continue;
      const location = `${config.sheet} 第 ${row + 1} 行`;
      const rawRemark = cells.remark.value === null ? '' : String(cells.remark.value);
      const originalStatus = cells.status.value === null ? null : String(cells.status.value);
      const originalProfitCents = cents(cells.profit.value, `${location} 原利润`, { signed: true });
      const originalFinalIncomeCents = cents(cells.finalIncome.value, `${location} 原最终收入`, { signed: true });
      const product = {
        brand: text(cells.brand.value), style: text(cells.style.value), sku: text(cells.sku.value), size: text(cells.size.value),
        purchaseCents: cents(cells.purchase.value, `${location} 购买价格`),
        rebateCents: cents(cells.rebate.value, `${location} 返利`),
        saleCents: cents(cells.sale.value, `${location} 出售价格`),
        shippingCents: cents(cells.shipping.value, `${location} 邮费`), ledgerYear: config.ledgerYear,
      };
      for (const key of ['brand', 'style', 'sku', 'size']) if (product[key].length > 250) throw new AppError(`${location} 商品文字信息超过 250 字`);
      const rawStatus = text(originalStatus);
      const explicitSold = rawStatus === '交易成功';
      const inferredSold = rawStatus === '' && product.saleCents !== null && originalFinalIncomeCents !== null;
      product.status = explicitSold || inferredSold ? 'sold' : 'unsold';
      explicitSoldCount += Number(explicitSold); inferredSoldCount += Number(inferredSold);
      const baseProfitCents = moneyKeys.every(key => product[key] !== null)
        ? product.saleCents - product.purchaseCents + product.rebateCents - product.shippingCents : null;
      product.profitCents = product.status === 'sold' ? baseProfitCents : null;
      const adjustments = parseRemark(rawRemark, location);
      if (rawRemark.trim() && !adjustments.length) {
        ignoredRemarkCount++;
        if (/\d/.test(rawRemark)) unclassifiedRemarks.push({ sheet: config.sheet, row: row + 1, rawRemark });
      }
      const commonSource = {
        fileName: cleanFileName, fileHash, sheet: config.sheet, row: row + 1, rawRemark, originalStatus,
        originalProfitCents, originalFinalIncomeCents, baseProfitCents,
        differenceCents: originalFinalIncomeCents !== null && baseProfitCents !== null ? originalFinalIncomeCents - baseProfitCents : null,
        statusRule: explicitSold ? 'explicit-sold' : inferredSold ? 'confirmed-inferred-sold' : rawStatus === '瑕疵' ? 'defect-unsold' : 'unsold',
        rawValues: Object.fromEntries(Object.entries(cells).map(([key, cell]) => [key, cell.value])),
        formulas: Object.fromEntries(Object.values(cells).filter(cell => cell.formula !== null).map(cell => [cell.address, cell.formula])),
        remarkAdjustments: adjustments,
      };
      product.source = { ...commonSource, key: `${fileHash}:${config.sheet}:${row + 1}:product` };
      products.push(product);
      for (const kind of ['income', 'loss']) {
        const items = adjustments.filter(item => item.kind === kind);
        if (!items.length) continue;
        const amountCents = items.reduce((sum, item) => sum + item.amountCents, 0);
        if (!Number.isSafeInteger(amountCents) || amountCents > MAX_CENTS) throw new AppError(`${location} 备注金额合计超过支持范围`);
        const identity = product.sku || `${product.brand} ${product.style}`.trim() || '未填货号商品';
        const categories = [...new Set(items.map(item => item.category))].join('、');
        const entry = { ledgerYear: config.ledgerYear, date: null, title: `${identity} · ${categories}`.slice(0, 200), amountCents,
          note: `货号：${product.sku || '未填写'}${product.size ? `；尺码：${product.size}` : ''}；${config.sheet} 第 ${row + 1} 行；原备注：${rawRemark}`,
          source: { ...commonSource, key: `${fileHash}:${config.sheet}:${row + 1}:${kind}`, adjustmentKind: kind },
        };
        if (entry.note.length > 2000) throw new AppError(`${location} 备注超过支持范围`);
        (kind === 'income' ? extraIncome : unexpectedLoss).push(entry);
      }
    }
    const yearProducts = products.slice(start.products), yearIncome = extraIncome.slice(start.income), yearLoss = unexpectedLoss.slice(start.loss);
    yearAudit.push({ ledgerYear: config.ledgerYear, sheet: config.sheet, productCount: yearProducts.length,
      soldCount: yearProducts.filter(product => product.status === 'sold').length,
      unsoldCount: yearProducts.filter(product => product.status === 'unsold').length,
      explicitSoldCount, inferredSoldCount,
      soldMissingCount: yearProducts.filter(product => product.status === 'sold' && product.profitCents === null).length,
      missing: Object.fromEntries(moneyKeys.map(key => [key, yearProducts.filter(product => product[key] === null).length])),
      extraIncomeCount: yearIncome.length, unexpectedLossCount: yearLoss.length,
      undatedEntryCount: yearIncome.length + yearLoss.length, ignoredRemarkCount, unclassifiedRemarks,
      totals: aggregate(yearProducts, yearIncome, yearLoss),
    });
  }
  if (!products.length) throw new AppError('历史 Excel 没有商品记录');
  if (products.length > MAX_RECORDS || extraIncome.length > MAX_RECORDS || unexpectedLoss.length > MAX_RECORDS) throw new AppError('历史记录数量超过支持上限');
  return { products, extraIncome, unexpectedLoss, importKey: fileHash, fileName: cleanFileName,
    auditSummary: { productCount: products.length, extraIncomeCount: extraIncome.length, unexpectedLossCount: unexpectedLoss.length,
      inferredSoldCount: yearAudit.reduce((sum, year) => sum + year.inferredSoldCount, 0),
      undatedEntryCount: extraIncome.length + unexpectedLoss.length, years: yearAudit,
      totals: aggregate(products, extraIncome, unexpectedLoss) },
  };
}
