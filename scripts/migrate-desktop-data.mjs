import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { readBackup } from '../server/store.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const appDataRoot = path.resolve(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'));
const desktopDataDir = path.resolve(appDataRoot, 'ProductLedger');
if (path.dirname(desktopDataDir) !== appDataRoot) throw new Error('桌面数据目录不正确');
const target = path.join(desktopDataDir, 'ledger.sqlite');
if (fs.existsSync(target)) {
  const snapshot = readBackup(target);
  console.log(`桌面版已有 ${snapshot.products.length} 件商品，保留现有数据库，不再次迁移。`);
} else {
  const response = await fetch('http://127.0.0.1:4318/api/backup');
  if (!response.ok) throw new Error('无法从现有账单读取安全备份，请先启动现有服务');
  const bytes = Buffer.from(await response.arrayBuffer());
  const stamp = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(new Date()).replace(/[ :]/g, '-');
  const backupPath = path.join(root, 'data', 'backups', `桌面迁移前备份-${stamp}.sqlite`);
  fs.mkdirSync(path.dirname(backupPath), { recursive: true });
  fs.writeFileSync(backupPath, bytes, { flag: 'wx' });
  const snapshot = readBackup(backupPath);
  fs.mkdirSync(desktopDataDir, { recursive: true });
  fs.writeFileSync(target, bytes, { flag: 'wx' });
  const migrated = readBackup(target);
  if (JSON.stringify(snapshot) !== JSON.stringify(migrated)) throw new Error('迁移数据校验不一致');
  console.log(JSON.stringify({ dataDir: desktopDataDir, products: migrated.products.length, sold: migrated.products.filter(p => p.status === 'sold').length, backup: backupPath, sha256: crypto.createHash('sha256').update(bytes).digest('hex') }));
}
