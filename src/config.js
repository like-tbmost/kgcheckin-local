import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(__dirname, '..');

const num = (v, fallback) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

/** 读取配置：环境变量 > config.json > 默认值 */
export function loadConfig() {
  const cfgPath = process.env.KG_CONFIG
    ? path.resolve(process.env.KG_CONFIG)
    : path.join(ROOT, 'config.json');

  let fileCfg = {};
  if (fs.existsSync(cfgPath)) {
    try {
      fileCfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    } catch (err) {
      throw new Error(`config.json 解析失败（${cfgPath}）：${err.message}`);
    }
  }

  const dataDir = path.resolve(ROOT, process.env.KG_DATA_DIR || 'data');
  const credentialsFile = process.env.CREDENTIALS_FILE
    ? path.resolve(process.env.CREDENTIALS_FILE)
    : path.resolve(ROOT, fileCfg.credentialsFile || 'data/credentials.json');

  const cfg = {
    configFile: cfgPath,
    dataDir,
    credentialsFile,
    concurrency: num(process.env.CONCURRENCY || fileCfg.concurrency, 3),
    claimIntervalMs: num(process.env.CLAIM_INTERVAL_MS || fileCfg.claimIntervalMs, 30000),
    requestTimeoutMs: num(process.env.REQUEST_TIMEOUT_MS || fileCfg.requestTimeoutMs, 12000),
    refreshOnEveryRun: process.env.REFRESH_ON_EVERY_RUN
      ? !['0', 'false', 'no', '否'].includes(String(process.env.REFRESH_ON_EVERY_RUN).toLowerCase())
      : fileCfg.refreshOnEveryRun !== false,
    proxy: process.env.KUGOU_API_PROXY || fileCfg.proxy || '',
    notify: { ...(fileCfg.notify || {}) },
  };

  // 通知渠道同时支持环境变量（方便青龙/NAS 直接配置）
  const NOTIFY_KEYS = [
    'WECOM_BOT_KEY', 'DINGTALK_BOT_KEY', 'DINGTALK_SECRET', 'FEISHU_BOT_KEY', 'YUNHU_BOT_KEY',
    'SERVERCHAN_SENDKEY', 'PUSHPLUS_TOKEN', 'PUSHPLUS_TOPIC', 'TG_BOT_TOKEN', 'TG_CHAT_ID',
    'BARK_KEY', 'BARK_GROUP', 'DISCORD_WEBHOOK', 'MAIL_HOST', 'MAIL_PORT', 'MAIL_USER',
    'MAIL_PASS', 'MAIL_TO',
  ];
  for (const key of NOTIFY_KEYS) {
    if (process.env[key]) cfg.notify[key] = process.env[key];
  }

  if (cfg.proxy) process.env.KUGOU_API_PROXY = cfg.proxy;
  fs.mkdirSync(cfg.dataDir, { recursive: true });
  return cfg;
}

/** 极简文件锁，避免多进程同时写凭据导致覆盖 */
export function withFileLock(lockFile, fn, staleMs = 15000) {
  fs.mkdirSync(path.dirname(lockFile), { recursive: true });
  const started = Date.now();
  while (true) {
    try {
      const fd = fs.openSync(lockFile, 'wx');
      try {
        return fn();
      } finally {
        fs.closeSync(fd);
        try { fs.unlinkSync(lockFile); } catch { /* ignore */ }
      }
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      let stale = false;
      try {
        stale = Date.now() - fs.statSync(lockFile).mtimeMs > staleMs;
      } catch { /* 锁已被释放 */ }
      if (stale) {
        try { fs.unlinkSync(lockFile); } catch { /* ignore */ }
        continue;
      }
      if (Date.now() - started > 20000) throw new Error('等待凭据文件锁超时');
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    }
  }
}

/** 原子写入 JSON */
export function writeJsonAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/** 读取凭据：优先 credentials.json，若不存在且配置了 USERINFO 环境变量则自动导入 */
export function loadCredentials(cfg) {
  const file = cfg.credentialsFile;
  if (fs.existsSync(file)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      const list = Array.isArray(parsed) ? parsed : parsed.users;
      if (!Array.isArray(list)) throw new Error('缺少 users 数组');
      return { users: list, file };
    } catch (err) {
      throw new Error(`凭据文件解析失败（${file}）：${err.message}`);
    }
  }
  if (process.env.USERINFO) {
    const users = JSON.parse(process.env.USERINFO).map((u) => ({
      userid: String(u.userid),
      token: String(u.token),
    }));
    saveCredentials(cfg, users);
    return { users, file };
  }
  return { users: [], file };
}

export function saveCredentials(cfg, users) {
  const lock = path.join(cfg.dataDir, '.credentials.lock');
  withFileLock(lock, () => writeJsonAtomic(cfg.credentialsFile, { users }));
}

/** 同一 userid 更新 token，否则新增；append=false 时重置为仅新登录的用户 */
export function upsertUsers(existing, incoming, append = true) {
  const result = append ? existing.map((u) => ({ ...u })) : [];
  for (const item of incoming) {
    if (!item || !item.userid || !item.token) continue;
    const userid = String(item.userid);
    const idx = result.findIndex((u) => String(u.userid) === userid);
    if (idx >= 0) {
      result[idx] = { ...result[idx], userid, token: String(item.token), lastError: '' };
    } else {
      result.push({ userid, token: String(item.token) });
    }
  }
  return result;
}

/** 北京时间 YYYY-MM-DD */
export function beijingDate(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(date);
  const get = (t) => parts.find((p) => p.type === t)?.value || '00';
  return `${get('year')}-${get('month')}-${get('day')}`;
}
