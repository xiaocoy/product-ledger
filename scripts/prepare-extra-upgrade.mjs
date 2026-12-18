import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { DatabaseSync, backup } from 'node:sqlite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = path.resolve(process.env.APPDATA, 'ProductLedger');
const source = path.join(dataDir, 'ledger.sqlite');
const backupDir = path.join(dataDir, 'backups');
const upgradeName = process.argv[2] || '模块扩展';
const resultFolder = process.argv[3] || 'extra-ledgers';
if (!/^[\p{L}\p{N}_-]{1,40}$/u.test(upgradeName) || !/^[a-z0-9-]{1,60}$/.test(resultFolder)) throw new Error('升级备份名称不正确');
if (path.dirname(source) !== dataDir || path.dirname(backupDir) !== dataDir) throw new Error('升级备份路径不正确');
fs.mkdirSync(backupDir, { recursive: true });
const date = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(new Date()).replace(/[ :]/g, '-');
const target = path.join(backupDir, `${upgradeName}前备份-${date}-${crypto.randomUUID().slice(0, 8)}.sqlite`);
const db = new DatabaseSync(source, { readOnly: true });
try {
  if (db.prepare('PRAGMA application_id').get().application_id !== 1279607879) throw new Error('用户数据库不是商品账单数据库');
  if (db.prepare('PRAGMA quick_check').get().quick_check !== 'ok') throw new Error('用户数据库完整性校验失败');
  const products = db.prepare('SELECT * FROM products ORDER BY id').all();
  const extraRows = table => db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table)
    ? db.prepare(`SELECT * FROM ${table} ORDER BY id`).all() : [];
  const snapshot = { products, extraIncome: extraRows('extra_income'), unexpectedLoss: extraRows('unexpected_loss'), backup: target };
  await backup(db, target);
  const outputDir = path.join(root, 'test-results', resultFolder);
  fs.mkdirSync(outputDir, { recursive: true });
  fs.writeFileSync(path.join(outputDir, 'user-before.json'), JSON.stringify(snapshot));
  console.log(JSON.stringify({ backedUp: true, products: products.length, extraIncome: snapshot.extraIncome.length, unexpectedLoss: snapshot.unexpectedLoss.length, backup: target }));
} finally { db.close(); }
