import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { call } from './kgapi.js';
import { loadCredentials, saveCredentials, upsertUsers } from './config.js';
import { log, maskIdentifier, summarizeResponse } from './logger.js';

const require = createRequire(import.meta.url);
const QRCode = require('qrcode');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const keyFile = (cfg) => path.join(cfg.dataDir, 'qr', 'keys.json');
const qrDir = (cfg) => path.join(cfg.dataDir, 'qr');

function parseFlags(args = []) {
  const flags = { count: 1, append: true, timeout: 180, ascii: true };
  for (const a of args) {
    if (a.startsWith('--count=')) flags.count = Math.max(1, Math.min(10, Number(a.split('=')[1]) || 1));
    else if (a === '--replace') flags.append = false;
    else if (a.startsWith('--timeout=')) flags.timeout = Math.max(30, Number(a.split('=')[1]) || 180);
    else if (a === '--no-ascii') flags.ascii = false;
  }
  return flags;
}

/** 生成 N 个二维码（本地 PNG + HTML + 终端字符画，无需上传到公开 Release） */
export async function generateQr(cfg, flags) {
  const dir = qrDir(cfg);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });

  const keys = [];
  for (let i = 0; i < flags.count; i++) {
    const res = await call('login_qr_key', { timestrap: Date.now() }, 2);
    if (res?.body?.status !== 1 || !res?.body?.data?.qrcode) {
      throw new Error(`获取二维码密钥失败：${JSON.stringify(summarizeResponse(res?.body))}`);
    }
    keys.push(res.body.data.qrcode);
  }

  const items = [];
  for (let i = 0; i < keys.length; i++) {
    const url = `https://h5.kugou.com/apps/loginQRCode/html/index.html?qrcode=${keys[i]}`;
    const idx = i + 1;
    await QRCode.toFile(path.join(dir, `qr-${idx}.png`), url, { width: 320, margin: 2 });
    if (flags.ascii) {
      const ascii = await QRCode.toString(url, { type: 'terminal', small: true, margin: 1 });
      log.title(`账号 ${idx}/${keys.length} 二维码（请用酷狗 APP 扫码）`);
      console.log(ascii);
    }
    items.push({ index: idx, url });
  }

  const html = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>酷狗扫码登录</title><style>body{font-family:sans-serif;background:#0d1117;color:#e6edf3;margin:0;padding:24px;display:flex;flex-wrap:wrap;gap:20px;justify-content:center}.card{background:#161b22;border:1px solid #30363d;border-radius:12px;padding:20px;text-align:center}img{width:280px;background:#fff;border-radius:8px;padding:12px}p{font-size:13px;color:#8b949e}</style></head><body>` +
    items.map((it) => `<div class="card"><h3>账号 ${it.index}/${items.length}</h3><img src="qr-${it.index}.png"><p>用酷狗音乐 APP 扫码 · 约 2 分钟内有效</p></div>`).join('') +
    `</body></html>`;
  fs.writeFileSync(path.join(dir, 'login.html'), html, 'utf8');
  fs.writeFileSync(keyFile(cfg), JSON.stringify({ keys, createdAt: Date.now(), append: flags.append }), 'utf8');

  log.ok(`已生成 ${keys.length} 个二维码，文件位于 ${dir}`);
  log.info(`也可浏览器打开 ${path.join(dir, 'login.html')} 扫码`);
  return keys;
}

/** 所有二维码「同时并行」轮询，避免上游串行等待导致后面的码过期 */
export async function waitQr(cfg, flags) {
  const file = keyFile(cfg);
  if (!fs.existsSync(file)) throw new Error('未找到二维码密钥，请先运行：node src/cli.js qr gen');
  const { keys, append = true } = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!Array.isArray(keys) || !keys.length) throw new Error('二维码密钥文件为空');

  const states = keys.map((key, i) => ({ index: i + 1, key, state: 'pending', user: null }));
  const { users } = loadCredentials(cfg);
  const started = Date.now();
  const deadline = started + flags.timeout * 1000;
  log.info(`并行等待 ${keys.length} 个账号扫码，最长 ${flags.timeout} 秒...`);

  while (Date.now() < deadline && states.some((s) => s.state === 'pending')) {
    await Promise.all(states.filter((s) => s.state === 'pending').map(async (s) => {
      try {
        const res = await call('login_qr_check', { key: s.key, timestrap: Date.now() }, 1);
        const status = res?.body?.data?.status;
        if (status === 4 && res.body.data.token) {
          s.state = 'success';
          s.user = { userid: String(res.body.data.userid), token: String(res.body.data.token) };
          log.ok(`账号 ${s.index}/${keys.length} 扫码登录成功（userid ${maskIdentifier(s.user.userid)}）`);
        } else if (status === 0) {
          s.state = 'expired';
          log.warn(`账号 ${s.index}/${keys.length} 二维码已过期，请重新生成`);
        }
      } catch (err) {
        log.warn(`账号 ${s.index}/${keys.length} 轮询异常：${err.message}`);
      }
    }));
    if (states.some((s) => s.state === 'pending')) await sleep(2500);
  }

  for (const s of states) if (s.state === 'pending') s.state = 'timeout';
  const loggedIn = states.filter((s) => s.state === 'success').map((s) => s.user);
  if (loggedIn.length) {
    const merged = upsertUsers(users, loggedIn, append);
    saveCredentials(cfg, merged);
    log.ok(`已保存 ${loggedIn.length} 个账号到 ${cfg.credentialsFile}`);
  }
  for (const s of states) {
    if (s.state !== 'success') log.warn(`账号 ${s.index}/${keys.length}：${s.state === 'expired' ? '二维码过期' : '等待超时'}`);
  }
  return { states, loggedIn };
}

export async function qrCommand(cfg, mode, args) {
  const flags = parseFlags(args);
  if (mode === 'gen') return generateQr(cfg, flags);
  if (mode === 'wait') return waitQr(cfg, flags);
  await generateQr(cfg, flags);
  return waitQr(cfg, flags);
}
