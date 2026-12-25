/**
 * 青龙面板专用入口（CommonJS，可直接粘贴到青龙脚本管理）
 * 使用前把整个 kgcheckin-local 目录放到 /ql/data/scripts/kgcheckin，
 * 或通过环境变量 KGCHECKIN_DIR 指定实际路径。
 */
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const dir = process.env.KGCHECKIN_DIR || '/ql/data/scripts/kgcheckin';
const args = process.argv.slice(2);
const cmd = args.length ? args : ['checkin'];

const r = spawnSync(process.execPath, [path.join(dir, 'src', 'cli.js'), ...cmd], {
  stdio: 'inherit',
  env: process.env,
  cwd: dir,
});
process.exit(r.status === null ? 1 : r.status);
