import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const workspace = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const options = {
  appRoot: workspace,
  file: process.env.LEDGER_HISTORY_FILE ? path.resolve(process.env.LEDGER_HISTORY_FILE) : null,
  dataDir: null,
  preview: false,
};
const args = process.argv.slice(2);
for (let index = 0; index < args.length; index++) {
  const argument = args[index];
  if (argument === '--preview') options.preview = true;
  else if (['--commit', '--app-root', '--file'].includes(argument)) {
    const value = args[++index];
    if (!value || value.startsWith('--')) throw new Error(`${argument} 需要明确路径`);
    options[argument === '--commit' ? 'dataDir' : argument === '--app-root' ? 'appRoot' : 'file'] = path.resolve(value);
  } else if (argument === '--help') {
    console.log('用法：node scripts/import-history.mjs --file <Excel路径> [--app-root <程序资源app路径>] [--preview | --commit <账单数据目录>]\n也可通过环境变量 LEDGER_HISTORY_FILE 指定 Excel 路径。\n默认只读预览；只有显式 --commit 才写入指定数据目录。');
    process.exit(0);
  } else throw new Error(`未知参数：${argument}`);
}
if (!options.file) throw new Error('请通过 --file <Excel路径> 或环境变量 LEDGER_HISTORY_FILE 指定历史 Excel 文件');
if (options.preview && options.dataDir) throw new Error('--preview 与 --commit 不能同时使用');
const appRoot = path.resolve(options.appRoot);
const { readHistoryWorkbook } = await import(pathToFileURL(path.join(appRoot, 'server', 'history.mjs')).href);
const payload = readHistoryWorkbook(await fs.readFile(options.file), path.basename(options.file));
const compact = { fileName: payload.fileName, importKey: payload.importKey, ...payload.auditSummary };
if (!options.dataDir) {
  console.log(JSON.stringify({ mode: 'preview', ...compact }, null, 2));
} else {
  const { LedgerStore } = await import(pathToFileURL(path.join(appRoot, 'server', 'store.mjs')).href);
  const store = new LedgerStore({ dataDir: options.dataDir, seedPath: null });
  try {
    if (typeof store.commitHistory !== 'function') throw new Error('目标程序尚未支持历史导入，请先更新程序资源');
    const result = store.commitHistory(payload);
    console.log(JSON.stringify({ mode: 'commit', ...result, auditSummary: payload.auditSummary }, null, 2));
  } finally { store.close(); }
}
