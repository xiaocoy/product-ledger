import { DatabaseSync, backup } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

// At 50,000 records, even two maximum amounts per profit remain safe integers.
export const MAX_CENTS = 90_000_000_000;
export const MAX_RECORDS = 50_000;
export const MAX_BATCH_CREATE_ROWS = 200;
export const MAX_BATCH_CREATE_ITEM_QTY = 500;
export const MAX_BATCH_CREATE_TOTAL = 1000;
export const moneyFields = ['purchaseCents', 'rebateCents', 'saleCents', 'shippingCents'];
export const SALE_PLATFORMS = ['dewu', 'xianyu'];
export const DEFAULT_BACKLOG_DAYS = 35;
export const MIN_BACKLOG_DAYS = 1;
export const MAX_BACKLOG_DAYS = 3650;
export const MAX_AUTO_BACKUPS = 20;
const MAX_METADATA_ROWS = MAX_RECORDS + 1000;
const MAX_HISTORY_SOURCE_ROWS = MAX_RECORDS * 3;
const BACKLOG_META_KEY = 'backlog_alert_days';
const moneyLabels = { purchaseCents: '进价', rebateCents: '返利', saleCents: '售价', shippingCents: '运费' };
const textFields = ['brand', 'style', 'sku', 'size'];
const APPLICATION_ID = 1279607879;
const SCHEMA_VERSION = '5';
export const DEFAULT_YEAR = 2026;
const entryTables = Object.freeze({ income: 'extra_income', loss: 'unexpected_loss' });
const shanghaiDateFormatter = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' });

export function shanghaiDateOf(value = new Date()) {
  const date = value instanceof Date ? value : new Date(value);
  const safe = Number.isFinite(date.getTime()) ? date : new Date();
  const parts = shanghaiDateFormatter.formatToParts(safe);
  return ['year', 'month', 'day'].map(type => parts.find(part => part.type === type)?.value).join('-');
}

export function validateDateString(value, label = '日期') {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || Number(value.slice(0, 4)) < 1) {
    throw new AppError(`请填写正确的${label}`);
  }
  const date = new Date(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw new AppError(`请填写真实有效的${label}`);
  }
  return value;
}

export function parseMoneyCents(value, location, { signed = false } = {}) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') {
    const amount = Math.round(value * 100);
    if (!Number.isFinite(value) || (!signed && value < 0) || Math.abs(value * 100 - amount) > 0.00001
      || !Number.isSafeInteger(amount) || Math.abs(amount) > MAX_CENTS) {
      throw new AppError(`${location} 不是有效金额（最多两位小数）`);
    }
    return amount;
  }
  const text = String(value).trim();
  if (text === '') return null;
  if (!(signed ? /^-?\d+(?:\.\d{1,2})?$/ : /^\d+(?:\.\d{1,2})?$/).test(text)) {
    throw new AppError(`${location} 不是有效金额（最多两位小数）`);
  }
  const negative = text.startsWith('-');
  const [whole, fraction = ''] = (negative ? text.slice(1) : text).split('.');
  const amount = (Number(whole) * 100 + Number(fraction.padEnd(2, '0'))) * (negative ? -1 : 1);
  if (!Number.isSafeInteger(amount) || Math.abs(amount) > MAX_CENTS) {
    throw new AppError(`${location} 超出支持范围`);
  }
  return amount;
}

export function validateBacklogDays(value) {
  if (!Number.isInteger(value) || value < MIN_BACKLOG_DAYS || value > MAX_BACKLOG_DAYS) {
    throw new AppError(`积压提醒天数应为 ${MIN_BACKLOG_DAYS} 至 ${MAX_BACKLOG_DAYS} 的整数`);
  }
  return value;
}

export class AppError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

function entryTable(kind) {
  if (!Object.hasOwn(entryTables, kind)) throw new AppError('收支记录类型不正确');
  return entryTables[kind];
}

export function validateYear(year) {
  if (!Number.isInteger(year) || year < 1900 || year > 9999) throw new AppError('账单年份应为 1900 至 9999 的整数');
  return year;
}

function sourceObject(value) {
  if (value === null || value === undefined) return null;
  let object = value;
  try { if (typeof value === 'string') object = JSON.parse(value); }
  catch { throw new AppError('历史来源信息格式不正确'); }
  if (!object || typeof object !== 'object' || Array.isArray(object) || typeof object.key !== 'string' || !object.key.trim() || object.key.length > 1000) throw new AppError('历史来源缺少有效的唯一标识');
  let encoded;
  try { encoded = JSON.stringify(object); } catch { throw new AppError('历史来源信息格式不正确'); }
  if (encoded.length > 20000) throw new AppError('历史来源信息过长');
  return JSON.parse(encoded);
}

function parseStoredSource(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    } catch { /* Fall through to strict validator for consistent error message. */ }
  }
  return sourceObject(value);
}

function exposedRow(row) { return { ...row, ledgerYear: row.ledgerYear ?? DEFAULT_YEAR, source: parseStoredSource(row.source) }; }

export function validateEntry(input, { allowUnknownDate = false } = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new AppError('收支记录格式不正确');
  if (!(allowUnknownDate && input.date === null)) validateDateString(input.date, '日期');
  if (typeof input.title !== 'string' || !input.title.trim() || input.title.length > 200) throw new AppError('请填写事项，最多 200 个字符');
  if (!Number.isSafeInteger(input.amountCents) || input.amountCents <= 0 || input.amountCents > MAX_CENTS) throw new AppError('金额必须大于 0，最多两位小数');
  const note = input.note ?? '';
  if (typeof note !== 'string' || note.length > 2000) throw new AppError('备注最多 2000 个字符');
  return { date: input.date, title: input.title.trim(), amountCents: input.amountCents, note: note.trim() };
}

function safeCents(value) {
  if (value > BigInt(Number.MAX_SAFE_INTEGER) || value < BigInt(Number.MIN_SAFE_INTEGER)) throw new AppError('汇总金额超过支持范围');
  return Number(value);
}

function formatYuan(cents) {
  const whole = Math.trunc(cents / 100);
  const fraction = String(Math.abs(cents) % 100).padStart(2, '0');
  return `${whole}.${fraction}`;
}

function composeReturnNote(product, disposition, fees, extraNote) {
  const name = [product.brand, product.style].filter(Boolean).join(' ') || '未填商品';
  const itemPart = [
    `${name}${product.size ? `（${product.size}）` : ''}`,
    product.sku ? `货号：${product.sku}` : '',
  ].filter(Boolean).join(' · ');
  const feeItems = [
    ['寄出运费', fees.outboundShippingCents],
    ['退回运费', fees.returnShippingCents],
    ['其他费用', fees.otherFeeCents],
  ].filter(([, cents]) => cents > 0).map(([label, cents]) => `${label} ¥${formatYuan(cents)}`);
  const parts = [itemPart];
  if (feeItems.length) parts.push(`费用：${feeItems.join(' + ')}`);
  if (disposition === 'refund') {
    const costItems = [];
    if (product.purchaseCents !== null) costItems.push(`原进价 ¥${formatYuan(product.purchaseCents)}`);
    if (product.rebateCents !== null && product.rebateCents > 0) costItems.push(`返利 ¥${formatYuan(product.rebateCents)}`);
    parts.push(costItems.length ? `${costItems.join('、')}已退回冲销` : '已退回原渠道并移除');
  }
  if (extraNote) parts.push(`备注：${extraNote}`);
  const text = parts.join('；');
  return text.length > 2000 ? `${text.slice(0, 1999)}…` : text;
}

export function validateProduct(input, { requireInfo = true, allowIncompleteSold = false, defaultAddedDate } = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new AppError('商品信息格式不正确');
  const product = {};
  for (const key of textFields) {
    const value = input[key] ?? '';
    if (typeof value !== 'string') throw new AppError('品牌、款式、货号和尺码必须是文字');
    if (value.length > 250) throw new AppError('商品文字信息不能超过 250 个字符');
    product[key] = value.trim();
  }
  if (requireInfo && (!product.brand || !product.style)) throw new AppError('请填写品牌和款式');
  product.status = input.status ?? 'unsold';
  if (!['unsold', 'sold'].includes(product.status)) throw new AppError('请选择已出售或未出售');
  const rawPlatform = input.salePlatform;
  if (rawPlatform !== undefined && rawPlatform !== null && !SALE_PLATFORMS.includes(rawPlatform)) {
    throw new AppError('销售平台仅支持得物或闲鱼');
  }
  product.salePlatform = product.status === 'sold' ? (rawPlatform ?? 'dewu') : null;
  product.addedDate = input.addedDate === undefined
    ? (defaultAddedDate ?? shanghaiDateOf())
    : validateDateString(input.addedDate, '添加时间');
  for (const key of moneyFields) {
    const value = input[key] ?? null;
    if (value !== null && (!Number.isSafeInteger(value) || value < 0 || value > MAX_CENTS)) {
      throw new AppError(`${moneyLabels[key]}应为非负金额，最多两位小数`);
    }
    product[key] = value;
  }
  if (product.status === 'sold' && !allowIncompleteSold) {
    const missing = moneyFields.filter(key => product[key] === null);
    if (missing.length) throw new AppError(`已出售商品请补充${missing.map(key => moneyLabels[key]).join('、')}；没有费用时填写 0`);
  }
  return product;
}

function computeProfitFields(row) {
  const hasPurchase = Number.isSafeInteger(row.purchaseCents);
  const hasRebate = Number.isSafeInteger(row.rebateCents);
  const netCostCents = row.status === 'sold'
    ? (hasPurchase && hasRebate ? row.purchaseCents - row.rebateCents : null)
    : (hasPurchase ? row.purchaseCents - (hasRebate ? row.rebateCents : 0) : null);
  const profitCents = row.status === 'sold' && moneyFields.every(key => Number.isSafeInteger(row[key]))
    ? row.saleCents - row.purchaseCents + row.rebateCents - row.shippingCents : null;
  const roi = profitCents !== null && netCostCents !== null && netCostCents > 0
    ? profitCents / netCostCents : null;
  return { netCostCents, profitCents, roi };
}

function summaryProductRow(row) {
  const { netCostCents, profitCents } = computeProfitFields(row);
  return {
    purchaseCents: row.purchaseCents,
    rebateCents: row.rebateCents,
    saleCents: row.saleCents,
    shippingCents: row.shippingCents,
    status: row.status,
    ledgerYear: row.ledgerYear ?? DEFAULT_YEAR,
    netCostCents,
    profitCents,
  };
}

export function withProfit(row) {
  const exposed = exposedRow(row);
  const addedDate = exposed.addedDate || shanghaiDateOf(exposed.createdAt);
  return { ...exposed, addedDate, ...computeProfitFields(exposed) };
}

function sumBigInt(rows, select) {
  return rows.reduce((sum, row) => sum + BigInt(select(row) ?? 0), 0n);
}

function aggregateSummary(products, income, loss) {
  const sold = products.filter(product => product.status === 'sold');
  const unsold = products.filter(product => product.status === 'unsold');
  const soldWithNetCost = sold.filter(product => product.netCostCents !== null);
  const unsoldWithPurchase = unsold.filter(product => product.purchaseCents !== null);
  const completeSold = sold.filter(product => product.profitCents !== null && product.netCostCents !== null);

  const metric = (rows, field) => ({
    cents: safeCents(sumBigInt(rows, row => row[field])),
    missingCount: rows.filter(row => row[field] === null).length,
  });

  const soldProfitBig = sumBigInt(completeSold, row => row.profitCents);
  const completeSoldNetCostBig = sumBigInt(completeSold, row => row.netCostCents);
  const completeSoldSalesBig = sumBigInt(completeSold, row => row.saleCents);
  const extraIncomeBig = sumBigInt(income, entry => entry.amountCents);
  const unexpectedLossBig = sumBigInt(loss, entry => entry.amountCents);
  const totalProfitBig = soldProfitBig + extraIncomeBig - unexpectedLossBig;

  const sales = metric(sold, 'saleCents');
  const shipping = metric(sold, 'shippingCents');
  const salesProfit = { cents: safeCents(soldProfitBig), missingCount: sold.length - completeSold.length };
  const soldNetCost = {
    cents: safeCents(sumBigInt(soldWithNetCost, row => row.netCostCents)),
    purchaseCents: safeCents(sumBigInt(soldWithNetCost, row => row.purchaseCents)),
    rebateCents: safeCents(sumBigInt(soldWithNetCost, row => row.rebateCents)),
    missingCount: sold.length - soldWithNetCost.length,
  };
  const inventory = {
    cents: safeCents(sumBigInt(unsoldWithPurchase, row => row.netCostCents)),
    purchaseCents: safeCents(sumBigInt(unsoldWithPurchase, row => row.purchaseCents)),
    rebateCents: safeCents(sumBigInt(unsoldWithPurchase, row => row.rebateCents)),
    missingCount: unsold.length - unsoldWithPurchase.length,
    rebateMissingCount: unsoldWithPurchase.filter(row => row.rebateCents === null).length,
  };
  const extraIncome = { cents: safeCents(extraIncomeBig), missingCount: 0 };
  const unexpectedLoss = { cents: safeCents(unexpectedLossBig), missingCount: 0 };
  const totalProfit = { cents: safeCents(totalProfitBig), missingCount: salesProfit.missingCount };
  const netPurchase = {
    cents: safeCents(BigInt(soldNetCost.cents) + BigInt(inventory.cents)),
    missingCount: soldNetCost.missingCount + inventory.missingCount,
    rebateMissingCount: inventory.rebateMissingCount,
  };
  const netInflow = {
    cents: safeCents(BigInt(sales.cents) - BigInt(shipping.cents) + extraIncomeBig - unexpectedLossBig),
    missingCount: sold.filter(row => row.saleCents === null || row.shippingCents === null).length,
  };
  const netCashflow = {
    cents: safeCents(BigInt(netInflow.cents) - BigInt(netPurchase.cents)),
    missingCount: salesProfit.missingCount + inventory.missingCount,
    rebateMissingCount: inventory.rebateMissingCount,
  };

  const metrics = {
    purchase: metric(products, 'purchaseCents'),
    rebate: metric(products, 'rebateCents'),
    sales,
    shipping,
    profit: { ...salesProfit },
    salesProfit,
    soldNetCost,
    inventory,
    netPurchase,
    extraIncome,
    unexpectedLoss,
    totalProfit,
    netInflow,
    netCashflow,
  };

  const eligibleCount = completeSold.length;
  const excludedCount = sold.length - completeSold.length;
  const completeSoldNetCostCents = safeCents(completeSoldNetCostBig);
  const completeSoldSalesCents = safeCents(completeSoldSalesBig);
  const rates = {
    salesRoi: {
      value: eligibleCount > 0 && completeSoldNetCostBig > 0n ? Number(soldProfitBig) / Number(completeSoldNetCostBig) : null,
      eligibleCount,
      excludedCount,
      numeratorCents: salesProfit.cents,
      denominatorCents: completeSoldNetCostCents,
    },
    totalRoi: {
      value: eligibleCount > 0 && completeSoldNetCostBig > 0n ? Number(totalProfitBig) / Number(completeSoldNetCostBig) : null,
      eligibleCount,
      excludedCount,
      numeratorCents: totalProfit.cents,
      denominatorCents: completeSoldNetCostCents,
    },
    salesMargin: {
      value: eligibleCount > 0 && completeSoldSalesBig > 0n ? Number(soldProfitBig) / Number(completeSoldSalesBig) : null,
      eligibleCount,
      excludedCount,
      numeratorCents: salesProfit.cents,
      denominatorCents: completeSoldSalesCents,
    },
    sellThroughRate: products.length > 0 ? sold.length / products.length : null,
    inventoryCapitalRatio: netPurchase.cents > 0 && netPurchase.missingCount === 0 && inventory.missingCount === 0
      ? inventory.cents / netPurchase.cents : null,
    shippingRatio: sales.cents > 0 && sales.missingCount === 0 && shipping.missingCount === 0
      ? shipping.cents / sales.cents : null,
  };

  return {
    counts: { total: products.length, sold: sold.length, unsold: unsold.length },
    metrics,
    rates,
    entryCounts: { extraIncome: income.length, unexpectedLoss: loss.length },
    soldBreakdown: {
      purchaseCents: soldNetCost.purchaseCents,
      rebateCents: soldNetCost.rebateCents,
      netCostCents: soldNetCost.cents,
      saleCents: sales.cents,
      shippingCents: shipping.cents,
      profitCents: salesProfit.cents,
    },
  };
}

function isSchemaCurrent(db) {
  const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(row => row.name));
  for (const name of ['products', 'metadata', 'extra_income', 'unexpected_loss', 'years', 'history_sources']) {
    if (!tables.has(name)) return false;
  }
  if (db.prepare("SELECT value FROM metadata WHERE key='schema_version'").get()?.value !== SCHEMA_VERSION) return false;
  if (db.prepare('PRAGMA application_id').get()?.application_id !== APPLICATION_ID) return false;
  const productCols = new Set(db.prepare('PRAGMA table_info(products)').all().map(column => column.name));
  for (const col of ['ledgerYear', 'source', 'salePlatform', 'addedDate']) {
    if (!productCols.has(col)) return false;
  }
  for (const table of Object.values(entryTables)) {
    const columns = db.prepare(`PRAGMA table_info(${table})`).all();
    if (!columns.some(column => column.name === 'ledgerYear') || !columns.some(column => column.name === 'source')) return false;
    if (columns.find(column => column.name === 'date')?.notnull) return false;
  }
  const indexes = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='index'").all().map(row => row.name));
  for (const table of ['products', ...Object.values(entryTables)]) {
    if (!indexes.has(`${table}_year`)) return false;
  }
  return Boolean(db.prepare('SELECT 1 FROM years LIMIT 1').get());
}

function initializeSchema(db) {
  if (isSchemaCurrent(db)) return;
  db.exec(`
    PRAGMA application_id = ${APPLICATION_ID};
    CREATE TABLE IF NOT EXISTS products (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      brand TEXT NOT NULL DEFAULT '', style TEXT NOT NULL DEFAULT '',
      sku TEXT NOT NULL DEFAULT '', size TEXT NOT NULL DEFAULT '',
      purchaseCents INTEGER, rebateCents INTEGER, saleCents INTEGER, shippingCents INTEGER,
      status TEXT NOT NULL CHECK(status IN ('sold','unsold')),
      salePlatform TEXT CHECK(salePlatform IN ('dewu','xianyu')),
      addedDate TEXT,
      createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL,
      ledgerYear INTEGER NOT NULL DEFAULT 2026, source TEXT
    );
    CREATE TABLE IF NOT EXISTS metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS extra_income (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      date TEXT, title TEXT NOT NULL, amountCents INTEGER NOT NULL CHECK(typeof(amountCents)='integer' AND amountCents>0),
      note TEXT NOT NULL DEFAULT '', createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL,
      ledgerYear INTEGER NOT NULL DEFAULT 2026, source TEXT
    );
    CREATE TABLE IF NOT EXISTS unexpected_loss (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      date TEXT, title TEXT NOT NULL, amountCents INTEGER NOT NULL CHECK(typeof(amountCents)='integer' AND amountCents>0),
      note TEXT NOT NULL DEFAULT '', createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL,
      ledgerYear INTEGER NOT NULL DEFAULT 2026, source TEXT
    );
    CREATE TABLE IF NOT EXISTS years (year INTEGER PRIMARY KEY CHECK(year BETWEEN 1900 AND 9999), createdAt TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS history_sources (key TEXT PRIMARY KEY, importKey TEXT NOT NULL);
  `);
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const table of ['products', ...Object.values(entryTables)]) {
      const columns = db.prepare(`PRAGMA table_info(${table})`).all();
      if (!columns.some(column => column.name === 'ledgerYear')) db.exec(`ALTER TABLE ${table} ADD COLUMN ledgerYear INTEGER NOT NULL DEFAULT 2026`);
      if (!columns.some(column => column.name === 'source')) db.exec(`ALTER TABLE ${table} ADD COLUMN source TEXT`);
      if (table === 'products' && !columns.some(column => column.name === 'salePlatform')) {
        db.exec("ALTER TABLE products ADD COLUMN salePlatform TEXT CHECK(salePlatform IN ('dewu','xianyu'))");
      }
      if (table === 'products' && !columns.some(column => column.name === 'addedDate')) {
        db.exec('ALTER TABLE products ADD COLUMN addedDate TEXT');
      }
      if (table !== 'products' && columns.find(column => column.name === 'date')?.notnull) {
        const sequence = db.prepare('SELECT seq FROM sqlite_sequence WHERE name=?').get(table)?.seq || 0;
        db.exec(`CREATE TABLE ${table}_v3 (
          id INTEGER PRIMARY KEY AUTOINCREMENT, date TEXT, title TEXT NOT NULL,
          amountCents INTEGER NOT NULL CHECK(typeof(amountCents)='integer' AND amountCents>0),
          note TEXT NOT NULL DEFAULT '', createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL,
          ledgerYear INTEGER NOT NULL DEFAULT 2026, source TEXT
        ); INSERT INTO ${table}_v3 SELECT id,date,title,amountCents,note,createdAt,updatedAt,ledgerYear,source FROM ${table};
        DROP TABLE ${table}; ALTER TABLE ${table}_v3 RENAME TO ${table};`);
        db.prepare('INSERT INTO sqlite_sequence(name,seq) SELECT ?,? WHERE NOT EXISTS(SELECT 1 FROM sqlite_sequence WHERE name=?)').run(table, sequence, table);
        db.prepare('UPDATE sqlite_sequence SET seq=MAX(seq,?) WHERE name=?').run(sequence, table);
      }
    }
    db.exec("UPDATE products SET salePlatform='dewu' WHERE status='sold' AND salePlatform IS NULL");
    db.exec("UPDATE products SET salePlatform=NULL WHERE status='unsold' AND salePlatform IS NOT NULL");
    const missingDates = db.prepare("SELECT id, createdAt FROM products WHERE addedDate IS NULL OR addedDate = ''").all();
    if (missingDates.length) {
      const fillDate = db.prepare('UPDATE products SET addedDate=? WHERE id=?');
      for (const row of missingDates) fillDate.run(shanghaiDateOf(row.createdAt), row.id);
    }
    const now = new Date().toISOString();
    db.prepare('INSERT OR IGNORE INTO years(year,createdAt) VALUES(?,?)').run(DEFAULT_YEAR, now);
    for (const table of ['products', ...Object.values(entryTables)]) {
      db.prepare(`INSERT OR IGNORE INTO years(year,createdAt) SELECT DISTINCT ledgerYear,? FROM ${table}`).run(now);
      db.exec(`CREATE INDEX IF NOT EXISTS ${table}_year ON ${table}(ledgerYear,id)`);
    }
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}

export class LedgerStore {
  constructor({ dataDir, seedPath }) {
    this.dataDir = dataDir;
    this.dbPath = path.join(dataDir, 'ledger.sqlite');
    this.backupDir = path.join(dataDir, 'backups');
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(this.backupDir, { recursive: true });
    this.db = new DatabaseSync(this.dbPath);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA busy_timeout = 5000; PRAGMA trusted_schema = OFF;');
    initializeSchema(this.db);
    const productCols = [...textFields, ...moneyFields, 'status', 'salePlatform', 'addedDate', 'createdAt', 'updatedAt', 'ledgerYear', 'source'];
    const entryCols = ['date', 'title', 'amountCents', 'note', 'createdAt', 'updatedAt', 'ledgerYear', 'source'];
    this.stmts = {
      getMeta: this.db.prepare('SELECT value FROM metadata WHERE key = ?'),
      setMeta: this.db.prepare('INSERT INTO metadata(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value'),
      hasYear: this.db.prepare('SELECT 1 FROM years WHERE year=?'),
      countProducts: this.db.prepare('SELECT COUNT(*) AS count FROM products'),
      insertProduct: this.db.prepare(`INSERT INTO products (${productCols.join(',')}) VALUES (${productCols.map(() => '?').join(',')})`),
      insertProductWithId: this.db.prepare(`INSERT INTO products (id,${productCols.join(',')}) VALUES (?,${productCols.map(() => '?').join(',')})`),
      insertEntry: Object.fromEntries(Object.entries(entryTables).map(([kind, table]) => [kind, {
        auto: this.db.prepare(`INSERT INTO ${table} (${entryCols.join(',')}) VALUES (${entryCols.map(() => '?').join(',')})`),
        withId: this.db.prepare(`INSERT INTO ${table} (id,${entryCols.join(',')}) VALUES (?,${entryCols.map(() => '?').join(',')})`),
      }])),
    };
    this.busy = false;
    this.closed = false;
    if (!this.getMeta('seed_initialized')) {
      this.transaction(() => {
        if (!this.count() && seedPath && fs.existsSync(seedPath)) {
          const seed = JSON.parse(fs.readFileSync(seedPath, 'utf8'));
          if (!Array.isArray(seed.products) || seed.products.length > MAX_RECORDS) throw new AppError('初始商品数据格式不正确');
          for (const input of seed.products) this.insertRaw(validateProduct({ ...input, status: 'unsold' }, { requireInfo: false }));
          if (seed.sourceHash) this.setImport(seed.sourceHash, seed.sourceName || '初始账单');
        }
        this.setMeta('seed_initialized', 'true');
        this.setMeta('schema_version', SCHEMA_VERSION);
      });
    } else if (this.getMeta('schema_version') !== SCHEMA_VERSION) {
      this.setMeta('schema_version', SCHEMA_VERSION);
    }
  }

  transaction(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try { const result = fn(); this.db.exec('COMMIT'); return result; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  assertOpen() { if (this.closed) throw new Error('database is not open'); }
  assertAvailable() { this.assertOpen(); if (this.busy) throw new AppError('正在恢复备份，请稍后重试', 409); }
  listYears() { return this.db.prepare('SELECT year FROM years ORDER BY year DESC').all().map(row => row.year); }
  assertYear(year = DEFAULT_YEAR) {
    this.assertOpen();
    validateYear(year);
    if (!this.stmts.hasYear.get(year)) throw new AppError('这个账单年份不存在，请先新建年份', 404);
    return year;
  }
  scopeLedgerYear(input) { return this.assertYear(input?.ledgerYear === undefined ? DEFAULT_YEAR : input.ledgerYear); }
  createYear(year) {
    this.assertAvailable(); validateYear(year);
    if (this.stmts.hasYear.get(year)) throw new AppError('这个账单年份已经存在', 409);
    this.db.prepare('INSERT INTO years(year,createdAt) VALUES(?,?)').run(year, new Date().toISOString());
    return year;
  }
  getMeta(key) { this.assertOpen(); return this.stmts.getMeta.get(key)?.value; }
  setMeta(key, value) { this.assertOpen(); this.stmts.setMeta.run(key, value); }
  getSettings() {
    const raw = this.getMeta(BACKLOG_META_KEY);
    if (raw !== undefined && /^\d+$/.test(raw)) {
      const parsed = Number(raw);
      if (parsed >= MIN_BACKLOG_DAYS && parsed <= MAX_BACKLOG_DAYS) return { backlogDays: parsed };
    }
    return { backlogDays: DEFAULT_BACKLOG_DAYS };
  }
  updateSettings(input) {
    this.assertAvailable();
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new AppError('设置格式不正确');
    const backlogDays = validateBacklogDays(input.backlogDays);
    this.setMeta(BACKLOG_META_KEY, String(backlogDays));
    return { backlogDays };
  }
  setImport(hash, name, year = DEFAULT_YEAR) {
    if (!/^[a-f0-9]{64}$/.test(hash)) throw new AppError('文件校验值不正确');
    this.assertYear(year);
    this.setMeta(`import:${year}:${hash}`, JSON.stringify({ name, ledgerYear: year, importedAt: new Date().toISOString() }));
  }
  wasImported(hash, year = DEFAULT_YEAR) { return Boolean(this.getMeta(`import:${year}:${hash}`) || (year === DEFAULT_YEAR && this.getMeta(`import:${hash}`))); }
  count() { this.assertOpen(); return this.stmts.countProducts.get().count; }
  list(year = DEFAULT_YEAR) { this.assertYear(year); return this.db.prepare('SELECT * FROM products WHERE ledgerYear=? ORDER BY id ASC').all(year).map(row => withProfit(row)); }
  get(id, year = DEFAULT_YEAR) {
    this.assertYear(year);
    const row = this.db.prepare('SELECT * FROM products WHERE id=? AND ledgerYear=?').get(id, year);
    if (!row) throw new AppError('这件商品不存在或已删除', 404);
    return withProfit({ ...row });
  }
  insertRaw(product, identity) {
    const now = new Date().toISOString();
    const createdAt = identity?.createdAt || now;
    const source = sourceObject(product.source);
    const salePlatform = product.status === 'sold' ? (product.salePlatform ?? 'dewu') : null;
    const addedDate = product.addedDate || shanghaiDateOf(createdAt);
    const values = [...textFields.map(key => product[key]), ...moneyFields.map(key => product[key]), product.status, salePlatform, addedDate, createdAt, identity?.updatedAt || now, product.ledgerYear ?? DEFAULT_YEAR, source === null ? null : JSON.stringify(source)];
    const result = identity
      ? this.stmts.insertProductWithId.run(identity.id, ...values)
      : this.stmts.insertProduct.run(...values);
    return Number(identity?.id ?? result.lastInsertRowid);
  }
  create(input) {
    this.assertAvailable();
    const year = this.scopeLedgerYear(input);
    if (this.count() >= MAX_RECORDS) throw new AppError('商品数量已达到支持上限');
    return this.get(this.insertRaw({ ...validateProduct(input), ledgerYear: year }), year);
  }
  batchCreate(input) {
    this.assertAvailable();
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new AppError('批量新增商品信息格式不正确');
    const year = this.scopeLedgerYear(input);
    const rawItems = input.items;
    if (!Array.isArray(rawItems) || !rawItems.length) throw new AppError('请至少填写一组尺码与数量');
    if (rawItems.length > MAX_BATCH_CREATE_ROWS) throw new AppError(`单次最多填写 ${MAX_BATCH_CREATE_ROWS} 组尺码`);
    const items = [];
    let totalCount = 0;
    for (const entry of rawItems) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new AppError('尺码与数量格式不正确');
      const rawSize = entry.size ?? '';
      if (typeof rawSize !== 'string') throw new AppError('品牌、款式、货号和尺码必须是文字');
      if (rawSize.length > 250) throw new AppError('商品文字信息不能超过 250 个字符');
      const quantity = entry.quantity;
      if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > MAX_BATCH_CREATE_ITEM_QTY) {
        throw new AppError(`每组尺码的数量应为 1 至 ${MAX_BATCH_CREATE_ITEM_QTY} 的整数`);
      }
      totalCount += quantity;
      if (totalCount > MAX_BATCH_CREATE_TOTAL) {
        throw new AppError(`单次最多批量新增 ${MAX_BATCH_CREATE_TOTAL} 件商品`);
      }
      items.push({ size: rawSize.trim(), quantity });
    }
    const base = validateProduct({
      brand: input.brand,
      style: input.style,
      sku: input.sku,
      size: '',
      addedDate: input.addedDate,
      purchaseCents: input.purchaseCents,
      rebateCents: input.rebateCents,
      saleCents: input.saleCents,
      shippingCents: input.shippingCents,
      status: 'unsold',
      salePlatform: null,
    });
    return this.transaction(() => {
      if (this.count() + totalCount > MAX_RECORDS) throw new AppError('商品数量已达到支持上限');
      const ids = [];
      for (const item of items) {
        for (let index = 0; index < item.quantity; index++) {
          ids.push(this.insertRaw({ ...base, size: item.size, ledgerYear: year }));
        }
      }
      const products = ids.map(id => this.get(id, year));
      return { createdCount: products.length, products };
    });
  }
  update(id, input, { preserveStatus = false } = {}) {
    this.assertAvailable();
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new AppError('商品信息格式不正确');
    const year = this.scopeLedgerYear(input);
    const current = this.get(id, year);
    const nextStatus = preserveStatus ? current.status : (input?.status ?? 'unsold');
    const merged = {
      ...input,
      ...(preserveStatus ? { status: current.status } : {}),
      ...(input?.salePlatform === undefined && nextStatus === 'sold' ? { salePlatform: current.salePlatform ?? 'dewu' } : {}),
    };
    const product = validateProduct(merged, {
      allowIncompleteSold: Boolean(current.source) && current.status === 'sold' && moneyFields.some(key => current[key] === null),
      defaultAddedDate: current.addedDate,
    });
    const keys = [...textFields, ...moneyFields, 'salePlatform', 'addedDate', ...(preserveStatus ? [] : ['status'])];
    this.db.prepare(`UPDATE products SET ${keys.map(key => `${key}=?`).join(',')}, updatedAt=? WHERE id=? AND ledgerYear=?`)
      .run(...keys.map(key => product[key]), new Date().toISOString(), id, year);
    return this.get(id, year);
  }
  changeStatus(id, input) {
    this.assertAvailable();
    if (!input || !['sold', 'unsold'].includes(input.status) || !['sold', 'unsold'].includes(input.expectedStatus)) {
      throw new AppError('请选择正确的出售状态');
    }
    const year = this.scopeLedgerYear(input);
    const current = this.get(id, year);
    if (current.status !== input.expectedStatus) throw new AppError('这件商品的状态已改变，请刷新列表后重新确认', 409);
    if (current.status === input.status) return current;
    const candidate = { ...current, status: input.status };
    if (input.status === 'sold') {
      if (input.salePlatform !== undefined && !SALE_PLATFORMS.includes(input.salePlatform)) {
        throw new AppError('销售平台仅支持得物或闲鱼');
      }
      candidate.salePlatform = input.salePlatform ?? 'dewu';
    } else {
      candidate.salePlatform = null;
    }
    const hasAmounts = input.status === 'sold' && input.amounts !== undefined;
    if (hasAmounts) {
      if (!input.amounts || typeof input.amounts !== 'object' || Array.isArray(input.amounts)) {
        throw new AppError('补充金额格式不正确');
      }
      for (const key of moneyFields) {
        if (Object.hasOwn(input.amounts, key)) candidate[key] = input.amounts[key];
      }
    }
    const validated = validateProduct(candidate, { requireInfo: false });
    const now = new Date().toISOString();
    const result = hasAmounts
      ? this.db.prepare('UPDATE products SET purchaseCents=?, rebateCents=?, saleCents=?, shippingCents=?, status=?, salePlatform=?, updatedAt=? WHERE id=? AND status=? AND ledgerYear=?')
          .run(validated.purchaseCents, validated.rebateCents, validated.saleCents, validated.shippingCents, input.status, validated.salePlatform, now, id, input.expectedStatus, year)
      : this.db.prepare('UPDATE products SET status=?, salePlatform=?, updatedAt=? WHERE id=? AND status=? AND ledgerYear=?')
          .run(input.status, validated.salePlatform, now, id, input.expectedStatus, year);
    if (result.changes !== 1) throw new AppError('这件商品的状态已改变，请刷新列表后重新确认', 409);
    return this.get(id, year);
  }
  batchMoneyField(field, label, input, { allowSplitTotal = false } = {}) {
    this.assertAvailable();
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new AppError(`批量${label}信息格式不正确`);
    const year = this.scopeLedgerYear(input);
    const ids = input.ids;
    const cents = input[field];
    const mode = input.mode === undefined ? 'empty-only' : input.mode;
    const splitMode = input.splitMode === undefined ? 'per-item' : input.splitMode;
    if (!Array.isArray(ids) || !ids.length || ids.length > MAX_RECORDS || ids.some(id => !Number.isSafeInteger(id) || id <= 0)) {
      throw new AppError('请选择有效商品，最多支持 50000 件');
    }
    if (new Set(ids).size !== ids.length) throw new AppError('选择的商品不能重复');
    if (!Number.isSafeInteger(cents) || cents < 0 || cents > MAX_CENTS) throw new AppError(`${label}应为非负金额，最多两位小数`);
    if (!['empty-only', 'overwrite'].includes(mode)) throw new AppError(`请选择正确的${label}填写方式`);
    if (allowSplitTotal) {
      if (!['per-item', 'split-total'].includes(splitMode)) throw new AppError(`请选择正确的${label}计算方式`);
    } else if (splitMode !== 'per-item') {
      throw new AppError(`${label}仅支持按单件填写`);
    }
    return this.transaction(() => {
      const find = this.db.prepare(`SELECT id, ${field} FROM products WHERE id=? AND ledgerYear=?`);
      const selected = ids.map(id => {
        const row = find.get(id, year);
        if (!row) throw new AppError('选择的商品不存在或已删除，请刷新后重新选择', 404);
        return row;
      });
      const targets = mode === 'empty-only' ? selected.filter(row => row[field] === null) : selected;
      const base = splitMode === 'split-total' && targets.length > 0 ? Math.floor(cents / targets.length) : cents;
      const remainder = splitMode === 'split-total' && targets.length > 0 ? cents % targets.length : 0;
      const update = this.db.prepare(`UPDATE products SET ${field}=?, updatedAt=? WHERE id=? AND ledgerYear=?`);
      const updatedAt = new Date().toISOString();
      const result = { selectedCount: ids.length, updatedCount: 0, skippedCount: 0, unchangedCount: 0 };
      let targetIndex = 0;
      for (const row of selected) {
        if (mode === 'empty-only' && row[field] !== null) { result.skippedCount++; continue; }
        const assignedCents = splitMode === 'split-total' ? base + (targetIndex < remainder ? 1 : 0) : cents;
        targetIndex++;
        if (row[field] === assignedCents) { result.unchangedCount++; continue; }
        if (update.run(assignedCents, updatedAt, row.id, year).changes !== 1) throw new AppError('选择的商品已改变，请刷新后重新选择', 409);
        result.updatedCount++;
      }
      return result;
    });
  }
  batchPurchase(input) { return this.batchMoneyField('purchaseCents', '进价', input); }
  batchShipping(input) { return this.batchMoneyField('shippingCents', '运费', input, { allowSplitTotal: true }); }
  batchRebate(input) { return this.batchMoneyField('rebateCents', '返利', input); }
  batchSale(input) { return this.batchMoneyField('saleCents', '售价', input); }
  batchSold(input) {
    this.assertAvailable();
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new AppError('批量出售信息格式不正确');
    const year = this.scopeLedgerYear(input);
    const { ids } = input;
    const salePlatform = input.salePlatform === undefined ? 'dewu' : input.salePlatform;
    if (!SALE_PLATFORMS.includes(salePlatform)) throw new AppError('销售平台仅支持得物或闲鱼');
    if (!Array.isArray(ids) || !ids.length || ids.length > MAX_RECORDS || ids.some(id => !Number.isSafeInteger(id) || id <= 0)) {
      throw new AppError('请选择有效商品，最多支持 50000 件');
    }
    if (new Set(ids).size !== ids.length) throw new AppError('选择的商品不能重复');
    return this.transaction(() => {
      const find = this.db.prepare('SELECT * FROM products WHERE id=? AND ledgerYear=?');
      const selected = ids.map(id => {
        const row = find.get(id, year);
        if (!row) throw new AppError(`商品 #${id} 不存在或已删除，请刷新后重新选择`, 404);
        return row;
      });
      const unsold = selected.filter(row => row.status !== 'sold');
      const missing = unsold.map(row => ({ id: row.id, fields: moneyFields.filter(key => row[key] === null) })).filter(row => row.fields.length);
      if (missing.length) {
        const details = missing.slice(0, 10).map(row => `商品 #${row.id} 缺少${row.fields.map(key => moneyLabels[key]).join('、')}`).join('；');
        throw new AppError(`请先补充金额后再批量标记已出售：${details}${missing.length > 10 ? `；另有 ${missing.length - 10} 件商品待补充` : ''}。没有费用时填写 0`);
      }
      for (const row of unsold) {
        try { validateProduct({ ...row, status: 'sold', salePlatform }, { requireInfo: false }); }
        catch (error) {
          if (error instanceof AppError) throw new AppError(`商品 #${row.id}：${error.message}`, error.status);
          throw error;
        }
      }
      const update = this.db.prepare("UPDATE products SET status='sold', salePlatform=?, updatedAt=? WHERE id=? AND status='unsold' AND ledgerYear=?");
      const updatedAt = new Date().toISOString();
      for (const row of unsold) {
        if (update.run(salePlatform, updatedAt, row.id, year).changes !== 1) throw new AppError(`商品 #${row.id} 的状态已改变，请刷新后重新选择`, 409);
      }
      return { selectedCount: selected.length, updatedCount: unsold.length, skippedCount: selected.length - unsold.length };
    });
  }
  returnProduct(id, input) {
    this.assertAvailable();
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new AppError('退回信息格式不正确');
    const year = this.scopeLedgerYear(input);
    const { disposition } = input;
    if (!['keep', 'refund'].includes(disposition)) throw new AppError('请选择退回后的处理方式');
    const parseFee = (value, label) => {
      const resolved = value === undefined || value === null ? 0 : value;
      if (!Number.isSafeInteger(resolved) || resolved < 0 || resolved > MAX_CENTS) {
        throw new AppError(`${label}应为非负金额，最多两位小数`);
      }
      return resolved;
    };
    const outboundShippingCents = parseFee(input.outboundShippingCents, '寄出运费');
    const returnShippingCents = parseFee(input.returnShippingCents, '退回运费');
    const otherFeeCents = parseFee(input.otherFeeCents, '其他费用');
    const totalBig = BigInt(outboundShippingCents) + BigInt(returnShippingCents) + BigInt(otherFeeCents);
    if (totalBig > BigInt(MAX_CENTS)) throw new AppError('合计损失金额超出支持范围');
    const totalLossCents = Number(totalBig);
    const extraNoteRaw = input.note ?? '';
    if (typeof extraNoteRaw !== 'string' || extraNoteRaw.length > 1000) throw new AppError('补充备注最多 1000 个字符');
    const extraNote = extraNoteRaw.trim();
    if (totalLossCents === 0 && input.date !== undefined && input.date !== null && input.date !== '') {
      validateDateString(input.date, '日期');
    }
    return this.transaction(() => {
      const current = this.get(id, year);
      if (current.status !== 'unsold') {
        throw new AppError('仅未出售商品支持查验退回，如需处理已售商品请先改回未出售', 409);
      }
      let lossEntry = null;
      if (totalLossCents > 0) {
        if (this.db.prepare('SELECT COUNT(*) AS count FROM unexpected_loss').get().count >= MAX_RECORDS) {
          throw new AppError('记录数量已达到支持上限');
        }
        const title = disposition === 'refund' ? '查验退回（退回原渠道）' : '查验退回（继续转卖）';
        const note = composeReturnNote(current, disposition, { outboundShippingCents, returnShippingCents, otherFeeCents }, extraNote);
        const validated = validateEntry({ date: input.date, title, amountCents: totalLossCents, note });
        const lossId = this.insertEntryRaw('loss', { ...validated, ledgerYear: year });
        lossEntry = this.getEntry('loss', lossId, year);
      }
      if (disposition === 'refund') {
        const result = this.db.prepare("DELETE FROM products WHERE id=? AND status='unsold' AND ledgerYear=?").run(id, year);
        if (result.changes !== 1) throw new AppError('这件商品的状态已改变，请刷新列表后重新确认', 409);
        return { disposition: 'refund', removedProductId: id, product: null, lossEntry };
      }
      const now = new Date().toISOString();
      const result = this.db.prepare("UPDATE products SET saleCents=NULL, shippingCents=NULL, salePlatform=NULL, updatedAt=? WHERE id=? AND status='unsold' AND ledgerYear=?").run(now, id, year);
      if (result.changes !== 1) throw new AppError('这件商品的状态已改变，请刷新列表后重新确认', 409);
      return { disposition: 'keep', removedProductId: null, product: this.get(id, year), lossEntry };
    });
  }
  delete(id, year = DEFAULT_YEAR) {
    this.assertAvailable(); this.get(id, year);
    this.db.prepare('DELETE FROM products WHERE id=? AND ledgerYear=?').run(id, year);
  }
  listEntries(kind, year = DEFAULT_YEAR) {
    this.assertYear(year);
    return this.db.prepare(`SELECT * FROM ${entryTable(kind)} WHERE ledgerYear=? ORDER BY id ASC`).all(year).map(exposedRow);
  }
  getEntry(kind, id, year = DEFAULT_YEAR) {
    this.assertYear(year);
    const row = this.db.prepare(`SELECT * FROM ${entryTable(kind)} WHERE id=? AND ledgerYear=?`).get(id, year);
    if (!row) throw new AppError('这条记录不存在或已删除', 404);
    return exposedRow(row);
  }
  insertEntryRaw(kind, entry, identity) {
    entryTable(kind);
    const now = new Date().toISOString();
    const source = sourceObject(entry.source);
    const values = [entry.date, entry.title, entry.amountCents, entry.note, identity?.createdAt || now, identity?.updatedAt || now, entry.ledgerYear ?? DEFAULT_YEAR, source === null ? null : JSON.stringify(source)];
    const statements = this.stmts.insertEntry[kind];
    const result = identity ? statements.withId.run(identity.id, ...values) : statements.auto.run(...values);
    return Number(identity?.id ?? result.lastInsertRowid);
  }
  createEntry(kind, input) {
    this.assertAvailable();
    const year = this.scopeLedgerYear(input);
    const table = entryTable(kind);
    if (this.db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get().count >= MAX_RECORDS) throw new AppError('记录数量已达到支持上限');
    return this.getEntry(kind, this.insertEntryRaw(kind, { ...validateEntry(input), ledgerYear: year }), year);
  }
  updateEntry(kind, id, input) {
    this.assertAvailable();
    const table = entryTable(kind);
    const year = this.scopeLedgerYear(input);
    const current = this.getEntry(kind, id, year);
    const entry = validateEntry(input, { allowUnknownDate: Boolean(current.source) });
    this.db.prepare(`UPDATE ${table} SET date=?,title=?,amountCents=?,note=?,updatedAt=? WHERE id=? AND ledgerYear=?`)
      .run(entry.date, entry.title, entry.amountCents, entry.note, new Date().toISOString(), id, year);
    return this.getEntry(kind, id, year);
  }
  deleteEntry(kind, id, year = DEFAULT_YEAR) {
    this.assertAvailable();
    const table = entryTable(kind);
    this.getEntry(kind, id, year);
    this.db.prepare(`DELETE FROM ${table} WHERE id=? AND ledgerYear=?`).run(id, year);
  }
  summary(year = DEFAULT_YEAR) {
    this.assertYear(year);
    const products = this.db.prepare('SELECT purchaseCents, rebateCents, saleCents, shippingCents, status, ledgerYear FROM products WHERE ledgerYear=?').all(year).map(summaryProductRow);
    const income = this.db.prepare('SELECT amountCents FROM extra_income WHERE ledgerYear=?').all(year);
    const loss = this.db.prepare('SELECT amountCents FROM unexpected_loss WHERE ledgerYear=?').all(year);
    return aggregateSummary(products, income, loss);
  }
  overview() {
    const products = this.db.prepare('SELECT purchaseCents, rebateCents, saleCents, shippingCents, status, ledgerYear FROM products').all().map(summaryProductRow);
    const income = this.db.prepare('SELECT amountCents, ledgerYear FROM extra_income').all();
    const loss = this.db.prepare('SELECT amountCents, ledgerYear FROM unexpected_loss').all();
    const byYear = rows => {
      const grouped = new Map();
      for (const row of rows) {
        const year = row.ledgerYear ?? DEFAULT_YEAR;
        if (!grouped.has(year)) grouped.set(year, []);
        grouped.get(year).push(row);
      }
      return grouped;
    };
    const yearlyProducts = byYear(products), yearlyIncome = byYear(income), yearlyLoss = byYear(loss);
    return {
      summary: aggregateSummary(products, income, loss),
      years: this.listYears().map(year => ({ year, summary: aggregateSummary(yearlyProducts.get(year) || [], yearlyIncome.get(year) || [], yearlyLoss.get(year) || []) })),
    };
  }
  commitImport(products, hash, name, year = DEFAULT_YEAR) {
    this.assertAvailable();
    this.assertYear(year);
    return this.transaction(() => {
      if (this.count() + products.length > MAX_RECORDS) throw new AppError('导入后的商品数量超过支持上限');
      for (const product of products) this.insertRaw({ ...validateProduct({ ...product, status: 'unsold' }, { requireInfo: false }), ledgerYear: year });
      this.setImport(hash, name, year);
      return products.length;
    });
  }
  commitHistory(input) {
    this.assertAvailable();
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new AppError('历史导入信息格式不正确');
    const { importKey, fileName, products = [], extraIncome = [], unexpectedLoss = [] } = input;
    if (typeof importKey !== 'string' || !importKey.trim() || importKey.length > 200 || typeof fileName !== 'string' || !fileName.trim() || fileName.length > 250) throw new AppError('历史导入来源标识不正确');
    for (const rows of [products, extraIncome, unexpectedLoss]) if (!Array.isArray(rows) || rows.length > MAX_RECORDS) throw new AppError('历史导入记录超过支持上限');
    const attach = row => {
      if (!row || typeof row !== 'object' || Array.isArray(row)) throw new AppError('历史记录格式不正确');
      const source = sourceObject(row.source);
      if (!source) throw new AppError('历史记录必须保留来源信息');
      return { ledgerYear: validateYear(row.ledgerYear), source };
    };
    const preparedProducts = products.map(row => ({ ...validateProduct(row, { requireInfo: false, allowIncompleteSold: true }), ...attach(row) }));
    const prepareEntries = rows => rows.map(row => ({ ...validateEntry(row, { allowUnknownDate: true }), ...attach(row) }));
    const preparedIncome = prepareEntries(extraIncome), preparedLoss = prepareEntries(unexpectedLoss);
    const keys = [...preparedProducts, ...preparedIncome, ...preparedLoss].map(row => row.source.key);
    if (new Set(keys).size !== keys.length) throw new AppError('历史导入中存在重复的来源记录', 409);
    return this.transaction(() => {
      if (this.getMeta(`history:${importKey}`)) throw new AppError('这份历史账单已经导入，不能重复追加', 409);
      const seen = this.db.prepare('SELECT 1 FROM history_sources WHERE key=?');
      if (keys.some(key => seen.get(key))) throw new AppError('这些历史来源记录已经导入，不能重复追加', 409);
      if (this.count() + preparedProducts.length > MAX_RECORDS) throw new AppError('商品数量已达到支持上限');
      for (const [kind, rows] of [['income', preparedIncome], ['loss', preparedLoss]]) if (this.db.prepare(`SELECT COUNT(*) AS count FROM ${entryTable(kind)}`).get().count + rows.length > MAX_RECORDS) throw new AppError('收支记录已达到支持上限');
      const now = new Date().toISOString();
      const years = new Set([2024, 2025, ...preparedProducts.map(row => row.ledgerYear), ...preparedIncome.map(row => row.ledgerYear), ...preparedLoss.map(row => row.ledgerYear)]);
      const addYear = this.db.prepare('INSERT OR IGNORE INTO years(year,createdAt) VALUES(?,?)');
      for (const year of years) addYear.run(year, now);
      for (const row of preparedProducts) this.insertRaw(row);
      for (const row of preparedIncome) this.insertEntryRaw('income', row);
      for (const row of preparedLoss) this.insertEntryRaw('loss', row);
      const remember = this.db.prepare('INSERT INTO history_sources(key,importKey) VALUES(?,?)');
      for (const key of keys) remember.run(key, importKey);
      this.setMeta(`history:${importKey}`, JSON.stringify({ fileName, importedAt: now }));
      return { productCount: products.length, extraIncomeCount: extraIncome.length, unexpectedLossCount: unexpectedLoss.length, years: this.listYears(), importKey };
    });
  }
  async backupTo(target) { await backup(this.db, target); }
  pruneAutomaticBackups(maxKeep = MAX_AUTO_BACKUPS) {
    if (!Number.isInteger(maxKeep) || maxKeep < 1) return;
    try {
      const files = fs.readdirSync(this.backupDir)
        .filter(name => /^恢复前备份-\d{4}-\d{2}-\d{2}-\d{2}-\d{2}-\d{2}-\d{3}\.sqlite$/.test(name))
        .sort((a, b) => b.localeCompare(a));
      for (const stale of files.slice(maxKeep)) {
        const target = path.join(this.backupDir, stale);
        if (path.dirname(target) === this.backupDir) {
          try { fs.unlinkSync(target); } catch { /* Ignore locked or already-removed backups. */ }
        }
      }
    } catch { /* Non-fatal cleanup error. */ }
  }
  async automaticBackup() {
    const date = new Date();
    const stamp = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
      .format(date).replace(/[ :]/g, '-') + '-' + String(date.getMilliseconds()).padStart(3, '0');
    const name = `恢复前备份-${stamp}.sqlite`;
    await this.backupTo(path.join(this.backupDir, name));
    this.pruneAutomaticBackups();
    return name;
  }
  async restore(snapshot) {
    this.assertAvailable(); this.busy = true;
    try {
      const backupName = await this.automaticBackup();
      const previousSequence = this.db.prepare("SELECT seq FROM sqlite_sequence WHERE name='products'").get()?.seq || 0;
      const previousExtraSequences = Object.fromEntries(Object.entries(entryTables).map(([kind, table]) => [kind, this.db.prepare('SELECT seq FROM sqlite_sequence WHERE name=?').get(table)?.seq || 0]));
      this.transaction(() => {
        this.db.exec('DELETE FROM products; DELETE FROM extra_income; DELETE FROM unexpected_loss; DELETE FROM metadata; DELETE FROM history_sources; DELETE FROM years; DELETE FROM sqlite_sequence WHERE name IN (\'products\',\'extra_income\',\'unexpected_loss\');');
        const yearRows = snapshot.yearRows || (snapshot.years || [DEFAULT_YEAR]).map(year => ({ year, createdAt: new Date().toISOString() }));
        const insertYear = this.db.prepare('INSERT INTO years(year,createdAt) VALUES(?,?)');
        for (const row of yearRows) insertYear.run(row.year, row.createdAt);
        for (const product of snapshot.products) this.insertRaw(product, product);
        // Do not reuse IDs from records that disappeared when restoring an older backup.
        const nextSequence = snapshot.products.reduce((max, product) => Math.max(max, product.id), Math.max(previousSequence, snapshot.sequence));
        this.db.prepare("INSERT INTO sqlite_sequence(name,seq) SELECT 'products',? WHERE NOT EXISTS(SELECT 1 FROM sqlite_sequence WHERE name='products')").run(nextSequence);
        this.db.prepare("UPDATE sqlite_sequence SET seq=? WHERE name='products'").run(nextSequence);
        for (const [kind, table] of Object.entries(entryTables)) {
          const entries = snapshot[kind === 'income' ? 'extraIncome' : 'unexpectedLoss'] || [];
          for (const entry of entries) this.insertEntryRaw(kind, entry, entry);
          const sequence = entries.reduce((max, entry) => Math.max(max, entry.id), Math.max(previousExtraSequences[kind], snapshot.extraSequences?.[kind] || 0));
          this.db.prepare('INSERT INTO sqlite_sequence(name,seq) SELECT ?,? WHERE NOT EXISTS(SELECT 1 FROM sqlite_sequence WHERE name=?)').run(table, sequence, table);
          this.db.prepare('UPDATE sqlite_sequence SET seq=? WHERE name=?').run(sequence, table);
        }
        for (const entry of snapshot.metadata) this.setMeta(entry.key, entry.value);
        const insertHistorySource = this.db.prepare('INSERT INTO history_sources(key,importKey) VALUES(?,?)');
        for (const row of snapshot.historySources || []) insertHistorySource.run(row.key, row.importKey);
        this.setMeta('seed_initialized', 'true'); this.setMeta('schema_version', SCHEMA_VERSION);
      });
      return { restoredCount: snapshot.products.length, extraIncomeCount: snapshot.extraIncome?.length || 0, unexpectedLossCount: snapshot.unexpectedLoss?.length || 0, years: this.listYears(), backupName };
    } finally { this.busy = false; }
  }
  close() { this.db.close(); this.closed = true; }
}

export function readBackup(filePath) {
  let db;
  try {
    db = new DatabaseSync(filePath, { readOnly: true });
    db.exec('PRAGMA trusted_schema=OFF;');
    if (db.prepare('PRAGMA application_id').get().application_id !== APPLICATION_ID) throw new AppError('请选择本系统生成的数据库备份');
    if (db.prepare('PRAGMA quick_check').get().quick_check !== 'ok') throw new AppError('备份文件校验失败');
    const rawMetadata = db.prepare(`SELECT key,value FROM metadata LIMIT ${MAX_METADATA_ROWS + 1}`).all();
    if (rawMetadata.length > MAX_METADATA_ROWS) throw new AppError('备份中的元数据数量超过支持上限');
    const metadata = rawMetadata.filter(row =>
      ['seed_initialized', 'schema_version', BACKLOG_META_KEY].includes(row.key) || /^import:(?:\d{4}:)?[a-f0-9]{64}$/.test(row.key) || /^history:.{1,200}$/.test(row.key));
    const schemaVersionText = metadata.find(row => row.key === 'schema_version')?.value;
    if (!['1', '2', '3', '4', '5'].includes(schemaVersionText)) throw new AppError('备份版本与本系统不兼容');
    const schemaVersion = Number(schemaVersionText);
    if (metadata.some(row => typeof row.value !== 'string' || row.value.length > 2000)) throw new AppError('备份文件信息不正确');
    const backlogMeta = metadata.find(row => row.key === BACKLOG_META_KEY);
    if (backlogMeta !== undefined) {
      if (!/^\d+$/.test(backlogMeta.value)) throw new AppError('备份中的积压提醒设置不正确');
      const parsedDays = Number(backlogMeta.value);
      if (!Number.isInteger(parsedDays) || parsedDays < MIN_BACKLOG_DAYS || parsedDays > MAX_BACKLOG_DAYS) {
        throw new AppError('备份中的积压提醒设置不正确');
      }
    }
    const checkTable = (name, expected) => {
      if (db.prepare('SELECT type FROM sqlite_master WHERE name=?').get(name)?.type !== 'table') throw new AppError('备份缺少完整账单数据表');
      const columns = db.prepare(`PRAGMA table_info(${name})`).all().map(row => row.name);
      if (columns.length !== expected.length || expected.some(key => !columns.includes(key))) throw new AppError('备份中的记录格式不正确');
    };
    const identity = row => {
      if (!Number.isSafeInteger(row.id) || row.id <= 0 || typeof row.createdAt !== 'string' || typeof row.updatedAt !== 'string' || !Number.isFinite(Date.parse(row.createdAt)) || !Number.isFinite(Date.parse(row.updatedAt))) throw new AppError('备份中的记录身份或日期不正确');
      return { id: row.id, createdAt: row.createdAt, updatedAt: row.updatedAt };
    };
    let yearRows = [{ year: DEFAULT_YEAR, createdAt: new Date().toISOString() }], historySources = [];
    if (schemaVersion >= 3) {
      checkTable('years', ['year', 'createdAt']);
      yearRows = db.prepare('SELECT year,createdAt FROM years ORDER BY year DESC').all().map(row => ({ ...row }));
      if (!yearRows.length || yearRows.length > 8100 || yearRows.some(row => typeof row.createdAt !== 'string' || !Number.isFinite(Date.parse(row.createdAt)))) throw new AppError('备份中的年份目录不正确');
      for (const row of yearRows) validateYear(row.year);
      checkTable('history_sources', ['key', 'importKey']);
      const rawHistorySources = db.prepare(`SELECT key,importKey FROM history_sources LIMIT ${MAX_HISTORY_SOURCE_ROWS + 1}`).all();
      if (rawHistorySources.length > MAX_HISTORY_SOURCE_ROWS) throw new AppError('备份中的历史来源索引超过支持上限');
      historySources = rawHistorySources.map(row => ({ ...row }));
      if (historySources.some(row => typeof row.key !== 'string' || !row.key || row.key.length > 1000 || typeof row.importKey !== 'string' || !row.importKey || row.importKey.length > 200)) throw new AppError('备份中的历史来源索引不正确');
    }
    const years = yearRows.map(row => row.year);
    const yearSet = new Set(years);
    const sourceKeys = new Set(historySources.map(row => row.key));
    const usedSourceKeys = new Set();
    const provenance = row => {
      const source = schemaVersion >= 3 ? sourceObject(row.source) : null;
      const ledgerYear = schemaVersion >= 3 ? validateYear(row.ledgerYear) : DEFAULT_YEAR;
      if (!yearSet.has(ledgerYear)) throw new AppError('备份中的记录所属年份不存在');
      if (source && !sourceKeys.has(source.key)) throw new AppError('备份缺少历史来源索引');
      if (source && usedSourceKeys.has(source.key)) throw new AppError('备份中有重复的历史来源记录');
      if (source) usedSourceKeys.add(source.key);
      return { ledgerYear, source };
    };
    checkTable('products', ['id', ...textFields, ...moneyFields, 'status', 'createdAt', 'updatedAt', ...(schemaVersion >= 3 ? ['ledgerYear', 'source'] : []), ...(schemaVersion >= 4 ? ['salePlatform'] : []), ...(schemaVersion >= 5 ? ['addedDate'] : [])]);
    const raw = db.prepare(`SELECT * FROM products ORDER BY id LIMIT ${MAX_RECORDS + 1}`).all();
    if (raw.length > MAX_RECORDS) throw new AppError('备份中的商品数量超过支持上限');
    const products = raw.map(row => {
      const origin = provenance(row);
      const idFields = identity(row);
      if (schemaVersion >= 4) {
        if (row.status === 'sold' && !SALE_PLATFORMS.includes(row.salePlatform)) throw new AppError('备份中的商品销售平台不正确');
        if (row.status === 'unsold' && row.salePlatform !== null) throw new AppError('备份中的未出售商品不应包含销售平台');
      }
      if (schemaVersion >= 5) {
        try { validateDateString(row.addedDate, '添加时间'); }
        catch { throw new AppError('备份中的商品添加时间不正确'); }
      }
      const normalized = {
        ...row,
        ...(schemaVersion < 4 ? { salePlatform: row.status === 'sold' ? 'dewu' : null } : {}),
        ...(schemaVersion < 5 ? { addedDate: shanghaiDateOf(idFields.createdAt) } : {}),
      };
      return { ...validateProduct(normalized, { requireInfo: false, allowIncompleteSold: Boolean(origin.source) }), ...idFields, ...origin };
    });
    if (new Set(products.map(product => product.id)).size !== products.length) throw new AppError('备份中的商品 ID 重复');
    const sequence = db.prepare("SELECT seq FROM sqlite_sequence WHERE name='products'").get()?.seq || 0;
    if (!Number.isSafeInteger(sequence) || sequence < 0) throw new AppError('备份中的商品序号不正确');
    const extraSequences = { income: 0, loss: 0 };
    const extras = { extraIncome: [], unexpectedLoss: [] };
    if (schemaVersion >= 2) {
      for (const [kind, tableName] of Object.entries(entryTables)) {
        checkTable(tableName, ['id', 'date', 'title', 'amountCents', 'note', 'createdAt', 'updatedAt', ...(schemaVersion >= 3 ? ['ledgerYear', 'source'] : [])]);
        const raw = db.prepare(`SELECT * FROM ${tableName} ORDER BY id LIMIT ${MAX_RECORDS + 1}`).all();
        if (raw.length > MAX_RECORDS) throw new AppError('备份中的收支记录超过支持上限');
        const entries = raw.map(row => {
          const origin = provenance(row);
          return { ...validateEntry(row, { allowUnknownDate: Boolean(origin.source) }), ...identity(row), ...origin };
        });
        if (new Set(entries.map(entry => entry.id)).size !== entries.length) throw new AppError('备份中的收支记录 ID 重复');
        const entrySequence = db.prepare('SELECT seq FROM sqlite_sequence WHERE name=?').get(tableName)?.seq || 0;
        if (!Number.isSafeInteger(entrySequence) || entrySequence < 0) throw new AppError('备份中的收支记录序号不正确');
        extras[kind === 'income' ? 'extraIncome' : 'unexpectedLoss'] = entries;
        extraSequences[kind] = entrySequence;
      }
    }
    return { products, metadata, sequence, ...extras, extraSequences, schemaVersion, years, yearRows, historySources };
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError('无法读取备份，请选择本系统生成的 .sqlite 文件');
  } finally { db?.close(); }
}
