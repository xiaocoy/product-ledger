import express from 'express';
import multer from 'multer';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { AppError, DEFAULT_YEAR, LedgerStore, readBackup, validateYear } from './store.mjs';
import { readExcel, exportExcel } from './excel.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOKEN_TTL = 10 * 60 * 1000;
const EXCEL_UPLOAD_LIMIT = 10 * 1024 * 1024;
const BACKUP_UPLOAD_LIMIT = 256 * 1024 * 1024;
const uploadExcel = multer({ storage: multer.memoryStorage(), limits: { fileSize: EXCEL_UPLOAD_LIMIT, files: 1 } });
const uploadBackup = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, callback) => callback(null, os.tmpdir()),
    filename: (_req, _file, callback) => callback(null, `ledger-restore-${crypto.randomUUID()}.sqlite`),
  }),
  limits: { fileSize: BACKUP_UPLOAD_LIMIT, files: 1 },
});
const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "frame-ancestors 'none'",
  "form-action 'self'",
].join('; ');

function fileName(value) {
  let name = value || '上传文件';
  if (![...name].some(char => char.charCodeAt(0) > 255)) {
    const decoded = Buffer.from(name, 'latin1').toString('utf8');
    if (!decoded.includes('\uFFFD')) name = decoded;
  }
  return path.basename(name.replace(/\\/g, '/'));
}
function download(res, name, type) {
  res.setHeader('Content-Type', type);
  res.setHeader('Content-Disposition', `attachment; filename="download.${name.split('.').at(-1)}"; filename*=UTF-8''${encodeURIComponent(name)}`);
}
function parseId(value) {
  if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value))) throw new AppError('商品 ID 不正确');
  return Number(value);
}
function requestYear(value) {
  if (value === undefined) return DEFAULT_YEAR;
  if (typeof value === 'number') return validateYear(value);
  if (typeof value !== 'string' || !/^\d{4}$/.test(value)) throw new AppError('请选择正确的账单年份');
  return validateYear(Number(value));
}
function fileStamp(date = new Date()) {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(date).replace(/[ :]/g, '-');
}

export function createApp(options = {}) {
  const dataDir = path.resolve(options.dataDir || process.env.LEDGER_DATA_DIR || path.join(root, 'data'));
  const seedPath = Object.hasOwn(options, 'seedPath') ? options.seedPath : path.join(root, 'data', 'seed.json');
  const store = new LedgerStore({ dataDir, seedPath });
  const tokens = new Map();
  const app = express();
  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', CONTENT_SECURITY_POLICY);
    next();
  });
  app.use('/api', (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    if (req.headers.origin && !['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      let origin;
      try { origin = new URL(req.headers.origin); } catch { return next(new AppError('请求来源不正确', 403)); }
      const requestHost = req.headers.host;
      const hostMatches = !requestHost || origin.host === requestHost;
      if (!['127.0.0.1', 'localhost'].includes(origin.hostname) || !hostMatches) {
        return next(new AppError('仅支持从本机当前页面操作账单', 403));
      }
    }
    next();
  });
  app.use(express.json({ limit: '1mb' }));
  const addToken = entry => {
    const now = Date.now();
    for (const [token, value] of tokens) if (now - value.createdAt > TOKEN_TTL) tokens.delete(token);
    if (tokens.size >= 10) tokens.delete(tokens.keys().next().value);
    const token = crypto.randomUUID(); tokens.set(token, { ...entry, createdAt: now }); return token;
  };
  const getToken = (token, kind) => {
    const entry = tokens.get(token);
    if (!entry || entry.kind !== kind || Date.now() - entry.createdAt > TOKEN_TTL) throw new AppError('预览已过期，请重新选择文件', 410);
    return entry;
  };
  const requiredFile = req => { if (!req.file) throw new AppError('请选择要上传的文件'); return req.file; };

  app.get('/api/health', (req, res) => res.json({ ok: true, app: 'product-ledger', pid: process.pid }));
  app.get('/api/settings', (req, res) => res.json(store.getSettings()));
  app.put('/api/settings', (req, res) => res.json(store.updateSettings(req.body)));
  app.get('/api/years', (req, res) => res.json({ years: store.listYears() }));
  app.post('/api/years', (req, res) => {
    const year = store.createYear(req.body?.year);
    res.status(201).json({ year, years: store.listYears() });
  });
  app.get('/api/products', (req, res) => res.json({ products: store.list(requestYear(req.query.year)) }));
  app.post('/api/products', (req, res) => res.status(201).json({ product: store.create({ ...req.body, status: 'unsold' }) }));
  app.post('/api/products/batch-create', (req, res) => res.status(201).json(store.batchCreate({ ...req.body, status: 'unsold' })));
  app.post('/api/products/batch-purchase', (req, res) => res.json(store.batchPurchase(req.body)));
  app.post('/api/products/batch-shipping', (req, res) => res.json(store.batchShipping(req.body)));
  app.post('/api/products/batch-rebate', (req, res) => res.json(store.batchRebate(req.body)));
  app.post('/api/products/batch-sale', (req, res) => res.json(store.batchSale(req.body)));
  app.post('/api/products/batch-sold', (req, res) => res.json(store.batchSold(req.body)));
  app.put('/api/products/:id', (req, res) => res.json({ product: store.update(parseId(req.params.id), req.body, { preserveStatus: true }) }));
  app.patch('/api/products/:id/status', (req, res) => res.json({ product: store.changeStatus(parseId(req.params.id), req.body) }));
  app.post('/api/products/:id/return', (req, res) => res.json(store.returnProduct(parseId(req.params.id), req.body)));
  app.delete('/api/products/:id', (req, res) => { store.delete(parseId(req.params.id), requestYear(req.query.year)); res.status(204).end(); });
  app.get('/api/summary', (req, res) => res.json(store.summary(requestYear(req.query.year))));
  app.get('/api/overview', (req, res) => res.json(store.overview()));

  for (const [route, kind] of [['extra-income', 'income'], ['unexpected-loss', 'loss']]) {
    app.get(`/api/${route}`, (req, res) => res.json({ entries: store.listEntries(kind, requestYear(req.query.year)) }));
    app.post(`/api/${route}`, (req, res) => res.status(201).json({ entry: store.createEntry(kind, req.body) }));
    app.put(`/api/${route}/:id`, (req, res) => res.json({ entry: store.updateEntry(kind, parseId(req.params.id), req.body) }));
    app.delete(`/api/${route}/:id`, (req, res) => { store.deleteEntry(kind, parseId(req.params.id), requestYear(req.query.year)); res.status(204).end(); });
  }

  app.post('/api/import/preview', uploadExcel.single('file'), (req, res) => {
    const file = requiredFile(req); const name = fileName(file.originalname);
    const ledgerYear = store.assertYear(requestYear(req.body?.ledgerYear ?? req.query.year));
    if (!name.toLowerCase().endsWith('.xlsx')) throw new AppError('请选择 .xlsx 格式的 Excel 文件');
    const hash = crypto.createHash('sha256').update(file.buffer).digest('hex');
    const products = readExcel(file.buffer);
    const token = addToken({ kind: 'import', products, hash, fileName: name, ledgerYear });
    const missing = Object.fromEntries([['purchase', 'purchaseCents'], ['rebate', 'rebateCents'], ['sale', 'saleCents'], ['shipping', 'shippingCents']]
      .map(([label, key]) => [label, products.filter(product => product[key] === null).length]));
    res.json({ token, fileName: name, ledgerYear, rowCount: products.length, duplicate: store.wasImported(hash, ledgerYear), missing,
      preview: products.slice(0, 5).map((product, index) => ({
        ...product, id: index + 1, ledgerYear, source: null,
        netCostCents: product.purchaseCents !== null ? product.purchaseCents - (product.rebateCents ?? 0) : null,
        profitCents: null, roi: null, createdAt: '', updatedAt: '',
      })) });
  });
  app.post('/api/import/commit', (req, res) => {
    const entry = getToken(req.body?.token, 'import');
    if (req.body?.ledgerYear !== undefined && (typeof req.body.ledgerYear !== 'number' || validateYear(req.body.ledgerYear) !== entry.ledgerYear)) throw new AppError('导入年份已改变，请按预览年份重新确认', 409);
    if (store.wasImported(entry.hash, entry.ledgerYear) && req.body?.allowDuplicate !== true) throw new AppError('这份文件已经导入过，请确认是否仍要重复添加', 409);
    const importedCount = store.commitImport(entry.products, entry.hash, entry.fileName, entry.ledgerYear);
    tokens.delete(req.body.token); res.json({ importedCount });
  });
  app.get('/api/export', (req, res) => {
    const year = requestYear(req.query.year);
    const buffer = exportExcel(store.list(year), { extraIncome: store.listEntries('income', year), unexpectedLoss: store.listEntries('loss', year), ledgerYear: year });
    download(res, `商品账单-${year}年-${fileStamp().slice(0, 10)}.xlsx`, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.send(buffer);
  });
  app.get('/api/backup', async (_req, res, next) => {
    const target = path.join(os.tmpdir(), `ledger-backup-${crypto.randomUUID()}.sqlite`);
    const cleanup = () => { try { fs.unlinkSync(target); } catch {} };
    try {
      await store.backupTo(target);
      const stat = fs.statSync(target);
      download(res, `商品账单备份-${fileStamp()}.sqlite`, 'application/octet-stream');
      res.setHeader('Content-Length', String(stat.size));
      const stream = fs.createReadStream(target);
      let cleaned = false;
      const cleanupOnce = () => { if (!cleaned) { cleaned = true; cleanup(); } };
      stream.once('close', cleanupOnce);
      res.once('close', () => { if (!res.writableEnded) stream.destroy(); });
      stream.once('error', error => { stream.destroy(); cleanupOnce(); next(error); });
      stream.pipe(res);
    } catch (error) {
      cleanup();
      next(error);
    }
  });
  app.post('/api/restore/preview', uploadBackup.single('file'), (req, res) => {
    const file = requiredFile(req);
    const target = file.path;
    const name = fileName(file.originalname);
    let snapshot;
    try {
      if (!name.toLowerCase().endsWith('.sqlite')) throw new AppError('请选择本系统生成的 .sqlite 备份');
      snapshot = readBackup(target);
    } finally {
      try { fs.unlinkSync(target); } catch {}
    }
    const token = addToken({ kind: 'restore', snapshot, fileName: name });
    res.json({ token, fileName: name, rowCount: snapshot.products.length, extraIncomeCount: snapshot.extraIncome.length, unexpectedLossCount: snapshot.unexpectedLoss.length, schemaVersion: snapshot.schemaVersion, years: snapshot.years });
  });
  app.post('/api/restore/commit', async (req, res) => {
    const entry = getToken(req.body?.token, 'restore');
    const result = await store.restore(entry.snapshot);
    tokens.delete(req.body.token); res.json(result);
  });

  app.use('/api', (req, res) => res.status(404).json({ error: '接口不存在' }));
  const dist = path.resolve(options.distDir || path.join(root, 'dist'));
  app.use('/assets', express.static(path.join(dist, 'assets'), { index: false, maxAge: '1y', immutable: true }));
  app.use(express.static(dist, { index: false, setHeaders: res => res.setHeader('Cache-Control', 'no-cache') }));
  for (const route of ['/', '/overview', '/dashboard', '/products', '/extra-ledger', '/purchases', '/extra-income', '/unexpected-loss']) {
    app.get(route, (req, res) => {
      if (!fs.existsSync(path.join(dist, 'index.html'))) return res.status(503).send('页面尚未构建，请先运行 npm run build。');
      res.sendFile('index.html', { root: dist });
    });
  }
  app.use((error, req, res, next) => {
    if (req.file?.path) { try { fs.unlinkSync(req.file.path); } catch {} }
    if (res.headersSent) return next(error);
    if (error instanceof multer.MulterError) {
      const limitLabel = req.path === '/api/restore/preview' ? '256MB' : '10MB';
      return res.status(400).json({ error: error.code === 'LIMIT_FILE_SIZE' ? `文件不能超过 ${limitLabel}` : '上传文件格式不正确' });
    }
    if (error instanceof SyntaxError && Object.hasOwn(error, 'body')) return res.status(400).json({ error: '提交的数据格式不正确' });
    if (!(error instanceof AppError)) console.error(error);
    res.status(error.status || 500).json({ error: error instanceof AppError ? error.message : '操作失败，请稍后重试' });
  });
  return { app, store, close: () => { tokens.clear(); store.close(); } };
}
