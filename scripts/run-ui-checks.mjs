import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptsDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(scriptsDir, '..');

const domScripts = [
  'verify-batch-shipping-ui.mjs',
  'verify-batch-sold-ui.mjs',
  'verify-extra-ledgers-ui.mjs',
  'verify-inline-status-ui.mjs',
  'verify-product-groups-ui.mjs',
  'verify-purchase-stats-ui.mjs',
  'verify-ux-optimizations-ui.mjs',
];

const electronScripts = [
  'verify-dashboard-ui.mjs',
  'verify-desktop-extension.mjs',
  'verify-overview-ui.mjs',
  'verify-table-scroll-ui.mjs',
  'verify-years-ui.mjs',
];

const mode = process.argv[2] || '--dom';
const list = mode === '--electron'
  ? electronScripts
  : mode === '--all'
    ? [...domScripts, ...electronScripts]
    : mode === '--dom'
      ? domScripts
      : null;

if (!list) {
  console.error('用法：node scripts/run-ui-checks.mjs [--dom | --electron | --all]');
  process.exit(1);
}

for (const script of list) {
  console.log(`\n▶ 运行 ${script} ...`);
  const code = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(scriptsDir, script)], {
      cwd: rootDir,
      stdio: 'inherit',
    });
    child.once('error', reject);
    child.once('exit', exitCode => resolve(exitCode ?? 1));
  });
  if (code !== 0) {
    console.error(`✖ ${script} 失败（退出码 ${code}）`);
    process.exit(code);
  }
}

console.log(`\n✔ 全部 ${list.length} 项 UI 验证脚本通过。`);
