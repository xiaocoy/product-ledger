import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import XLSX from 'xlsx';
import { readHistoryWorkbook } from './history.mjs';
import { LedgerStore } from './store.mjs';

const header2024 = ['商品信息', '尺码', '品牌', '款式', '购买价格', '得物出售价格', '利润', '返利', '邮费', '最终收入', ' 售出情况', '备注'];
const header2025 = ['商品信息', '尺码', '品牌', '款式', '购买价格', '得物出售价格', '返利', '邮费', '最终收入', '备注'];
function workbook(rows2024, rows2025, modify) {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([header2024, ...rows2024]), 'Sheet1');
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([header2025, ...rows2025]), 'Sheet2');
  modify?.(book);
  return XLSX.write(book, { type: 'buffer', bookType: 'xlsx' });
}
const old = (overrides = {}) => {
  const row = ['same-sku', '44', '测试品牌', '测试款式', 100, 150, 999, 0, 5, 999, '交易成功', ''];
  for (const [index, value] of Object.entries(overrides)) row[index] = value;
  return row;
};
const recent = (overrides = {}) => {
  const row = ['same-sku', '44', '测试品牌', '测试款式', 100, 150, 0, 5, 999, ''];
  for (const [index, value] of Object.entries(overrides)) row[index] = value;
  return row;
};

test('历史两年独立映射，利润只按原四项金额重算，旧结果仅保留来源', () => {
  const buffer = workbook([old({ 11: '闪电，客户退货平台补28' })], [recent({ 9: '袋子4.8，拼包4.3，拼盒50' })]);
  const result = readHistoryWorkbook(buffer, '得物货款.xlsx');
  assert.equal(result.products.length, 2);
  for (const product of result.products) {
    assert.equal(product.profitCents, 4500);
    assert.equal(product.purchaseCents, 10000); assert.equal(product.saleCents, 15000);
    assert.equal(product.rebateCents, 0); assert.equal(product.shippingCents, 500);
    assert.equal(product.source.originalFinalIncomeCents, 99900);
    assert.equal(product.source.differenceCents, 95400);
  }
  assert.equal(result.products[0].ledgerYear, 2024); assert.equal(result.products[1].ledgerYear, 2025);
  assert.equal(result.extraIncome[0].amountCents, 2800); assert.equal(result.extraIncome[0].date, null);
  assert.equal(result.unexpectedLoss.length, 1); assert.equal(result.unexpectedLoss[0].amountCents, 5910);
  assert.equal(result.unexpectedLoss[0].date, null);
  assert.match(result.unexpectedLoss[0].note, /货号：same-sku/);
  assert.equal(result.auditSummary.totals.salesProfitCents, 9000);
  assert.equal(result.auditSummary.totals.totalProfitCents, 5890);
});

test('空白保持null，原交易成功的缺金额保留sold且利润null，瑕疵与未成交保留unsold', () => {
  const buffer = workbook([
    old({ 4: null, 5: null, 6: null, 7: null, 8: 1.14, 9: -10.14, 11: '闪电取回6.5' }),
    old({ 4: null, 5: null, 6: null, 7: 0, 8: 2.56, 9: -10.56, 10: '瑕疵', 11: '退货8元' }),
    old({ 4: 0, 5: 0, 6: 0, 7: 0, 8: 0, 9: 0, 10: null }),
    old({ 5: null, 9: null, 10: null, 11: '退货闪电' }),
    old({ 10: '待确认', 11: '订单12345 型号2' }),
  ], [recent({ 5: null, 8: null, 9: '袋子6元' }), recent({ 5: null, 8: null, 9: '袋子4.8' })]);
  const result = readHistoryWorkbook(buffer);
  const [incomplete, defect, zero, noSale, unknown] = result.products;
  assert.equal(incomplete.status, 'sold'); assert.equal(incomplete.profitCents, null);
  assert.equal(incomplete.purchaseCents, null); assert.equal(incomplete.saleCents, null); assert.equal(incomplete.rebateCents, null);
  assert.equal(defect.status, 'unsold'); assert.equal(defect.profitCents, null);
  assert.equal(zero.status, 'sold'); assert.equal(zero.profitCents, 0);
  assert.equal(noSale.status, 'unsold'); assert.equal(unknown.status, 'unsold');
  assert.equal(result.products[5].status, 'unsold'); assert.equal(result.products[6].status, 'unsold');
  assert.deepEqual(result.unexpectedLoss.map(entry => entry.amountCents), [650, 800, 600, 480]);
  assert.equal(result.auditSummary.inferredSoldCount, 1);
  assert.equal(result.auditSummary.years[0].soldMissingCount, 1);
  assert.equal(result.auditSummary.years[0].unclassifiedRemarks[0].rawRemark, '订单12345 型号2');
});

test('已确认的包装/退换货/额外运费按源行合计，不解析产品编号或无金额说明', () => {
  const result = readHistoryWorkbook(workbook([
    old({ 11: '闪电袋子2元包3.5盒37' }),
    old({ 11: '闪电瑕疵换货17.6元' }),
    old({ 11: '瑕疵退货9块' }),
    old({ 11: '运费8块' }),
    old({ 11: '闪电' }),
    old({ 11: '退货闪电' }),
    old({ 11: '订单12345 版本2' }),
  ], [recent({ 9: '拼盒25，拼包3，退货13' }), recent({ 9: '袋子0元' })]));
  assert.deepEqual(result.unexpectedLoss.map(entry => entry.amountCents), [4250, 1760, 900, 800, 4100]);
  assert.equal(result.extraIncome.length, 0);
  assert.equal(result.unexpectedLoss[0].source.remarkAdjustments.length, 3);
  assert.equal(result.unexpectedLoss[4].source.row, 2);
  assert.ok(result.unexpectedLoss.every(entry => entry.title.includes('same-sku') || entry.note.includes('same-sku')));
  assert.ok(result.unexpectedLoss.every(entry => entry.date === null));
});

test('相同商品货号尺码保持独立；来源key稳定，商品与调整不同key，重复导入用内容hash识别', () => {
  const buffer = workbook([old({ 11: '退货8元' }), old({ 11: '退货8元' })], [recent()]);
  const first = readHistoryWorkbook(buffer, '原文件.xlsx');
  const repeat = readHistoryWorkbook(buffer, '重命名文件.xlsx');
  assert.equal(first.products.length, 3);
  assert.equal(first.importKey, repeat.importKey);
  assert.deepEqual(first.products.map(product => product.source.key), repeat.products.map(product => product.source.key));
  const records = [...first.products, ...first.extraIncome, ...first.unexpectedLoss];
  assert.equal(new Set(records.map(record => record.source.key)).size, records.length);
  assert.equal(first.products[0].source.row, 2); assert.equal(first.products[1].source.row, 3);
  assert.match(first.importKey, /^[a-f0-9]{64}$/);
  assert.equal(first.products[0].source.fileName, '原文件.xlsx');
  assert.equal(first.products[0].source.fileHash, first.importKey);
  assert.equal(first.products[0].source.rawRemark, '退货8元');
  assert.equal(first.products[0].source.originalStatus, '交易成功');
  assert.notEqual(first.importKey, readHistoryWorkbook(workbook([old({ 4: 101 })], [recent()])).importKey);
});

test('原公式缓存和原文留在source，浮点缓存可按分核对，差额不会额外生成收支', () => {
  const buffer = workbook([old({ 9: 12.18000000000001 })], [recent()], book => {
    book.Sheets.Sheet1.G2 = { t: 'n', v: 27.74000000000001, f: 'F2-E2' };
  });
  const result = readHistoryWorkbook(buffer);
  assert.equal(result.products[0].source.originalProfitCents, 2774);
  assert.equal(result.products[0].source.originalFinalIncomeCents, 1218);
  assert.equal(result.products[0].source.formulas.G2, 'F2-E2');
  assert.equal(result.products[0].profitCents, 4500);
  assert.equal(result.extraIncome.length, 0); assert.equal(result.unexpectedLoss.length, 0);
});

test('错误表头、缺工作表、非法金额不静默导入', () => {
  assert.throws(() => readHistoryWorkbook(Buffer.alloc(0)), /为空/);
  assert.throws(() => readHistoryWorkbook(workbook([old({ 4: -1 })], [recent()])), /购买价格/);
  assert.throws(() => readHistoryWorkbook(workbook([old({ 11: '袋子4.888' })], [recent()])), /备注/);
  assert.throws(() => readHistoryWorkbook(workbook([old()], [recent()], book => { book.Sheets.Sheet2.E1.v = '错误'; })), /表头/);
  const book = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([header2024, old()]), 'Sheet1');
  assert.throws(() => readHistoryWorkbook(XLSX.write(book, { type: 'buffer', bookType: 'xlsx' })), /缺少 Sheet2/);
});

test('解析payload与历史存储合同兼容，重复文件/来源拒绝，历史元数据受保护', t => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-history-contract-'));
  const store = new LedgerStore({ dataDir, seedPath: null });
  t.after(() => {
    store.close();
    const resolved = path.resolve(dataDir);
    if (path.dirname(resolved) !== path.resolve(os.tmpdir()) || !path.basename(resolved).startsWith('ledger-history-contract-')) throw new Error('测试清理路径不正确');
    fs.rmSync(resolved, { recursive: true, force: true });
  });
  const current = store.create({ brand: '当前商品', style: '2026保留', sku: 'current', size: '44', purchaseCents: 100, rebateCents: 0, saleCents: null, shippingCents: null });
  const payload = readHistoryWorkbook(workbook([
    old({ 11: '闪电，客户退货平台补28' }),
    old({ 4: null, 5: null, 6: null, 7: null, 8: 1.14, 9: -10.14, 11: '闪电取回6.5' }),
  ], [recent({ 9: '袋子4.8' }), recent({ 5: null, 8: null, 9: '袋子6元' })]));
  const result = store.commitHistory(payload);
  assert.equal(result.productCount, 4); assert.equal(result.extraIncomeCount, 1); assert.equal(result.unexpectedLossCount, 3);
  assert.deepEqual(store.get(current.id), current, '2026当前账单完全保留');
  const rows2024 = store.list(2024), rows2025 = store.list(2025);
  assert.equal(rows2024.length, 2); assert.equal(rows2025.length, 2);
  assert.equal(rows2024[0].profitCents, 4500); assert.equal(rows2024[1].profitCents, null);
  assert.equal(rows2024[1].status, 'sold'); assert.equal(rows2024[1].purchaseCents, null);
  assert.deepEqual(rows2024[0].source, payload.products[0].source);
  assert.equal(store.listEntries('income', 2024)[0].date, null);
  assert.equal(store.listEntries('loss', 2025).length, 2);
  assert.equal(store.summary(2024).metrics.totalProfit.cents, 6650);
  assert.equal(store.summary(2025).metrics.totalProfit.cents, 3420);
  assert.throws(() => store.commitHistory(payload), error => error.status === 409 && /已经导入/.test(error.message));
  assert.throws(() => store.commitHistory({ ...payload, importKey: 'different-import' }), error => error.status === 409 && /来源记录已经导入/.test(error.message));
  assert.deepEqual(store.list(2024), rows2024, '重复导入整批不改变记录');
  const edited = store.update(rows2024[0].id, { ...rows2024[0], style: '可以编辑商品', source: { key: 'tampered' }, ledgerYear: 2024 });
  assert.deepEqual(edited.source, rows2024[0].source, '普通编辑不改变历史来源');
  store.delete(rows2025[1].id, 2025);
  assert.throws(() => store.commitHistory({ ...payload, importKey: 'another-import' }), error => error.status === 409, '删除记录仍保留来源重复保护');
});
