import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LedgerStore } from './store.mjs';

function fixture(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-weighted-rates-'));
  const store = new LedgerStore({ dataDir, seedPath: null });
  t.after(() => {
    store.close();
    const resolved = path.resolve(dataDir);
    if (path.dirname(resolved) !== path.resolve(os.tmpdir()) || !path.basename(resolved).startsWith('ledger-weighted-rates-')) {
      throw new Error('比率测试清理路径不正确');
    }
    fs.rmSync(resolved, { recursive: true, force: true });
  });
  return store;
}

const product = overrides => ({
  brand: '测试品牌', style: '加权比率测试', sku: 'same-sku', size: '44',
  purchaseCents: 10_000, rebateCents: 0, saleCents: 12_000, shippingCents: 0,
  status: 'sold', ...overrides,
});

function assertClose(actual, expected, label) {
  if (expected === null) assert.equal(actual, null, `${label} 应为 null`);
  else {
    assert.equal(typeof actual, 'number', `${label} 应为数字`);
    assert.ok(Number.isFinite(actual), `${label} 应为有限值`);
    assert.ok(Math.abs(actual - expected) < 1e-12, `${label} 期望 ${expected}，实际 ${actual}`);
  }
}

test('资金回报率与销售净利率采用金额加权（先求和再相除），返利冲减净成本', t => {
  const store = fixture(t);
  // 商品1：进价100、返利0 -> 净成本100、利润20（单件ROI 20%）
  const first = store.create(product());
  // 商品2：进价1100、返利100 -> 净成本1000、售价1200、运费100 -> 利润100（单件ROI 10%）
  const second = store.create(product({ purchaseCents: 110_000, rebateCents: 10_000, saleCents: 120_000, shippingCents: 10_000 }));
  // 未售商品不计入销售比率，但计入库存净成本
  store.create(product({ status: 'unsold', purchaseCents: 50_000, rebateCents: 5_000, saleCents: 99_999 }));
  // 历史缺失进价的已售记录同时排除出分子和分母
  store.insertRaw(product({ purchaseCents: null, saleCents: 30_000 }));

  assert.equal(first.netCostCents, 10_000);
  assertClose(first.roi, 0.2, '商品1单件ROI');
  assert.equal(second.netCostCents, 100_000);
  assertClose(second.roi, 0.1, '商品2单件ROI');

  const summary = store.summary();
  // 加权销售 ROI = (2000 + 10000) / (10000 + 100000) = 12000 / 110000（而非算术平均 15%）
  assertClose(summary.rates.salesRoi.value, 12_000 / 110_000, '加权销售ROI');
  assert.equal(summary.rates.salesRoi.eligibleCount, 2);
  assert.equal(summary.rates.salesRoi.excludedCount, 1);
  // 加权销售净利率 = 12000 / (12000 + 120000)（排除缺失进价那件的售价，分子分母同集合对齐）
  assertClose(summary.rates.salesMargin.value, 12_000 / 132_000, '加权销售净利率');
  // 综合 ROI（无额外收支时等于销售 ROI）
  assertClose(summary.rates.totalRoi.value, 12_000 / 110_000, '综合ROI');
  // 未售库存净成本 = 50000 - 5000 = 45000
  assert.equal(summary.metrics.inventory.cents, 45_000);
  assert.equal(summary.metrics.inventory.purchaseCents, 50_000);
  assert.equal(summary.metrics.inventory.rebateCents, 5_000);
});

test('综合 ROI 反映额外收入与意外损失的影响，销售 ROI 保持纯商品交易口径', t => {
  const store = fixture(t);
  store.create(product({ purchaseCents: 30_000, rebateCents: 1_000, saleCents: 35_000, shippingCents: 800 })); // 净成本290，利润52
  store.createEntry('income', { date: '2026-11-20', title: '平台补偿', amountCents: 1_000, note: '' });
  store.createEntry('loss', { date: '2026-11-21', title: '包材退货', amountCents: 3_000, note: '' });
  const summary = store.summary();
  assertClose(summary.rates.salesRoi.value, 5_200 / 29_000, '销售ROI');
  assertClose(summary.rates.totalRoi.value, 3_200 / 29_000, '综合ROI');
  assertClose(summary.rates.salesMargin.value, 5_200 / 35_000, '销售净利率');
});

test('未售商品返利待补按方案A暂以进价计入库存净成本并提示，三表恒等式完全勾稽', t => {
  const store = fixture(t);
  // 已售：进价300、返利20、售价350、运费10 -> 净成本280、利润60
  store.create(product({ purchaseCents: 30_000, rebateCents: 2_000, saleCents: 35_000, shippingCents: 1_000 }));
  // 未售1：进价300、返利20（已到手）-> 净成本280
  const u1 = store.create(product({ status: 'unsold', purchaseCents: 30_000, rebateCents: 2_000, saleCents: null, shippingCents: null }));
  // 未售2：进价200、返利暂空 -> 方案A暂按200计并记1件返利待补
  const u2 = store.create(product({ status: 'unsold', purchaseCents: 20_000, rebateCents: null, saleCents: null, shippingCents: null }));
  // 未售3：进价暂空、返利5 -> 不计入库存净成本，不倒扣其返利
  const u3 = store.create(product({ status: 'unsold', purchaseCents: null, rebateCents: 500, saleCents: null, shippingCents: null }));
  store.createEntry('income', { date: '2026-11-20', title: '额外收入', amountCents: 5_000, note: '' });
  store.createEntry('loss', { date: '2026-11-21', title: '意外损失', amountCents: 3_000, note: '' });

  assert.equal(u1.netCostCents, 28_000);
  assert.equal(u2.netCostCents, 20_000);
  assert.equal(u3.netCostCents, null);

  const summary = store.summary();
  assert.equal(summary.metrics.inventory.cents, 48_000);
  assert.equal(summary.metrics.inventory.purchaseCents, 50_000);
  assert.equal(summary.metrics.inventory.rebateCents, 2_000);
  assert.equal(summary.metrics.inventory.missingCount, 1);
  assert.equal(summary.metrics.inventory.rebateMissingCount, 1);
  // 投入恒等式：累计净投入 = 已售净成本 + 库存净成本
  assert.equal(summary.metrics.netPurchase.cents, summary.metrics.soldNetCost.cents + summary.metrics.inventory.cents);
  // 资金恒等式：净现金流 = 总利润 - 库存净成本
  assert.equal(summary.metrics.netCashflow.cents, summary.metrics.totalProfit.cents - summary.metrics.inventory.cents);
  // 存在未售进价缺失时，压货占比返回 null
  assert.equal(summary.rates.inventoryCapitalRatio, null);

  // 补齐 u3 进价后，压货占比立即精确计算（即使 u2 返利仍待补）
  store.update(u3.id, { ...u3, purchaseCents: 10_500 }, { preserveStatus: true });
  const complete = store.summary();
  assert.equal(complete.metrics.inventory.cents, 58_000); // 28000 + 20000 + 10000
  assert.equal(complete.metrics.inventory.missingCount, 0);
  assert.equal(complete.metrics.inventory.rebateMissingCount, 1);
  assertClose(complete.rates.inventoryCapitalRatio, 58_000 / (28_000 + 58_000), '压货资金占比');
  assert.equal(complete.metrics.netCashflow.cents, complete.metrics.totalProfit.cents - complete.metrics.inventory.cents);
});

test('0元购与返利大于进价：单件ROI为null，汇总加权仅要求净成本合计大于0', t => {
  const store = fixture(t);
  const free = store.create(product({ purchaseCents: 0, rebateCents: 0, saleCents: 5_000, shippingCents: 0 }));
  assert.equal(free.netCostCents, 0);
  assert.equal(free.profitCents, 5_000);
  assert.equal(free.roi, null);
  assert.equal(store.summary().rates.salesRoi.value, null);
  assertClose(store.summary().rates.salesMargin.value, 1, '0元购销售净利率100%');

  // 再加一件正常商品（净成本100，利润20），汇总净成本=100>0，0元购的50元利润自然并入整体回报
  store.create(product({ purchaseCents: 10_000, rebateCents: 0, saleCents: 12_000, shippingCents: 0 }));
  const mixed = store.summary();
  assertClose(mixed.rates.salesRoi.value, 7_000 / 10_000, '含0元购的加权ROI');
  assert.equal(mixed.rates.salesRoi.eligibleCount, 2);
  assert.equal(mixed.rates.salesRoi.excludedCount, 0);
});

test('历史已售缺任一金额不参与比率，无有效已售商品时所有销售比率为 null', t => {
  const store = fixture(t);
  assert.equal(store.summary().rates.salesRoi.value, null);
  assert.equal(store.summary().rates.totalRoi.value, null);
  assert.equal(store.summary().rates.salesMargin.value, null);
  store.create(product({ status: 'unsold' }));
  for (const field of ['purchaseCents', 'rebateCents', 'saleCents', 'shippingCents']) {
    const id = store.insertRaw(product({ [field]: null }));
    assert.equal(store.get(id).profitCents, null);
    assert.equal(store.get(id).roi, null);
  }
  const summary = store.summary();
  assert.equal(summary.rates.salesRoi.value, null);
  assert.equal(summary.rates.salesRoi.eligibleCount, 0);
  assert.equal(summary.rates.salesRoi.excludedCount, 4);
});

test('修改出售状态、金额或返利后比率与库存净成本实时重算且保留完整精度', t => {
  const store = fixture(t);
  const first = store.create(product({ purchaseCents: 300, rebateCents: 0, saleCents: 301 }));
  const second = store.create(product({ purchaseCents: 700, rebateCents: 0, saleCents: 705, status: 'unsold' }));
  assertClose(store.summary().rates.salesRoi.value, 1 / 300, '单件精度');
  store.update(second.id, { ...second, status: 'sold' });
  assertClose(store.summary().rates.salesRoi.value, 6 / 1000, '两件加权精度');
  assert.equal(store.summary().metrics.inventory.cents, 0);
  store.update(second.id, { ...second, status: 'unsold' });
  assert.equal(store.summary().metrics.inventory.cents, 700);
  assertClose(store.summary().rates.salesRoi.value, 1 / 300, '改回未售后恢复');
  store.update(first.id, { ...first, status: 'unsold' });
  assert.equal(store.summary().rates.salesRoi.value, null);
});
