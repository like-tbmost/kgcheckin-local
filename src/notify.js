/**
 * 统一通知模块（10 个渠道）
 * 相比上游修复：全部解析业务返回码、Telegram 不再强制 Markdown、Bark 改用 POST、
 * SMTP 改为顺序命令+响应校验的状态机（避免提前判定成功）。
 */
import crypto from 'node:crypto';
import net from 'node:net';
import tls from 'node:tls';
import { log } from './logger.js';

const TIMEOUT = 10000;

async function postJson(url, payload, headers = {}) {
  const resp = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(TIMEOUT),
  });
  let data = null;
  try { data = await resp.json(); } catch { /* 非 JSON 响应 */ }
  return { resp, data };
}

function check(data, okCodes, resp, label) {
  if (!data) return resp?.ok ? true : `${label} 返回非 JSON 内容（HTTP ${resp?.status}）`;
  const code = data.errcode ?? data.code ?? data.status;
  if (code === undefined) return resp?.ok ? true : `HTTP ${resp?.status}`;
  if (okCodes.includes(Number(code))) return true;
  return `${label} 业务失败：${data.errmsg || data.msg || data.message || JSON.stringify(data)}`;
}

const channels = {
  async wecom(title, content, env) {
    const { resp, data } = await postJson(`https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=${env.WECOM_BOT_KEY}`, {
      msgtype: 'text', text: { content: `${title}\n\n${content}` },
    });
    return check(data, [0], resp, '企业微信');
  },
  async dingtalk(title, content, env) {
    let url = `https://oapi.dingtalk.com/robot/send?access_token=${env.DINGTALK_BOT_KEY}`;
    if (env.DINGTALK_SECRET) {
      const ts = Date.now();
      const sign = crypto.createHmac('sha256', env.DINGTALK_SECRET).update(`${ts}\n${env.DINGTALK_SECRET}`).digest('base64');
      url += `&timestamp=${ts}&sign=${encodeURIComponent(sign)}`;
    }
    const { resp, data } = await postJson(url, {
      msgtype: 'markdown', markdown: { title, text: `### ${title}\n\n${content}` },
    });
    return check(data, [0], resp, '钉钉');
  },
  async feishu(title, content, env) {
    const { resp, data } = await postJson(`https://open.feishu.cn/open-apis/bot/v2/hook/${env.FEISHU_BOT_KEY}`, {
      msg_type: 'text', content: { text: `${title}\n\n${content}` },
    });
    return check(data, [0], resp, '飞书');
  },
  async yunhu(title, content, env) {
    const { resp, data } = await postJson('https://www.yhchat.com/bot/send?key=' + env.YUNHU_BOT_KEY, {
      msg: { text: `${title}\n\n${content}` },
    });
    return check(data, [0, 200], resp, '云湖');
  },
  async serverchan(title, content, env) {
    const resp = await fetch(`https://sctapi.ftqq.com/${env.SERVERCHAN_SENDKEY}.send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ title, desp: content }),
      signal: AbortSignal.timeout(TIMEOUT),
    });
    const data = await resp.json().catch(() => null);
    return check(data, [0], resp, 'Server酱');
  },
  async pushplus(title, content, env) {
    const body = { token: env.PUSHPLUS_TOKEN, title, content, template: 'txt' };
    if (env.PUSHPLUS_TOPIC) body.topic = env.PUSHPLUS_TOPIC;
    const { resp, data } = await postJson('https://www.pushplus.plus/send', body);
    return check(data, [200], resp, 'PushPlus');
  },
  async telegram(title, content, env) {
    // 纯文本发送，不做 Markdown 解析，避免内容里的 _ / ` / [ 导致 400
    const { resp, data } = await postJson(`https://api.telegram.org/bot${env.TG_BOT_TOKEN}/sendMessage`, {
      chat_id: env.TG_CHAT_ID, text: `${title}\n\n${content}`,
    });
    return data?.ok === true ? true : `Telegram 失败：${data?.description || `HTTP ${resp.status}`}`;
  },
  async bark(title, content, env) {
    const base = env.BARK_KEY.startsWith('http') ? env.BARK_KEY.replace(/\/$/, '') : 'https://api.day.app';
    const body = { title, body: content };
    if (env.BARK_GROUP) body.group = env.BARK_GROUP;
    const url = env.BARK_KEY.startsWith('http') ? `${base}/push` : `${base}/${env.BARK_KEY}/push`;
    const { resp, data } = await postJson(url, body);
    return check(data, [200], resp, 'Bark');
  },
  async discord(title, content, env) {
    const resp = await fetch(env.DISCORD_WEBHOOK, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: `**${title}**\n\n${content}`.slice(0, 2000) }),
      signal: AbortSignal.timeout(TIMEOUT),
    });
    return resp.status >= 200 && resp.status < 300 ? true : `Discord HTTP ${resp.status}`;
  },
  async mail(title, content, env) {
    return sendMailSMTP(title, content, {
      host: env.MAIL_HOST,
      port: Number(env.MAIL_PORT) || 465,
      user: env.MAIL_USER,
      pass: env.MAIL_PASS,
      to: env.MAIL_TO,
    });
  },
};

/** 顺序命令式最小 SMTP 客户端：每条命令都等待并校验响应 */
function sendMailSMTP(title, content, cfg) {
  return new Promise((resolve, reject) => {
    const { host, port, user, pass, to } = cfg;
    const subject = `=?UTF-8?B?${Buffer.from(title).toString('base64')}?=`;
    const body = [
      `From: ${user}`, `To: ${to}`, `Subject: ${subject}`,
      `Date: ${new Date().toUTCString()}`,
      'MIME-Version: 1.0', 'Content-Type: text/plain; charset=UTF-8',
      'Content-Transfer-Encoding: 8bit', '',
      String(content).replace(/^\./gm, '..').replace(/\r?\n/g, '\r\n'),
    ].join('\r\n');

    let socket;
    let buffer = '';
    let waiter = null;
    let settled = false;
    const timer = setTimeout(() => fail(new Error('SMTP 超时')), 15000);

    function fail(err) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (waiter) { const w = waiter; waiter = null; w.reject(err); }
      if (socket) socket.destroy();
      reject(err);
    }
    function succeed() {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(true);
    }
    function onChunk(chunk) {
      buffer += chunk;
      while (true) {
        const idx = buffer.indexOf('\r\n');
        if (idx === -1) break;
        const line = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        const code = parseInt(line.slice(0, 3), 10);
        const multiLine = line[3] === '-';
        if (!waiter) continue;
        waiter.lines.push(line);
        if (!multiLine) {
          const w = waiter;
          waiter = null;
          w.resolve({ code, line, lines: w.lines });
        }
      }
    }
    function attach(sock) {
      socket = sock;
      socket.setEncoding('utf8');
      socket.on('data', onChunk);
      socket.on('error', fail);
      socket.on('close', () => { if (!settled) fail(new Error('SMTP 连接被关闭')); });
    }
    function expect(expectedCodes) {
      return new Promise((res, rej) => {
        if (buffer) return fail(new Error('SMTP 缓冲区异常'));
        waiter = { resolve: res, reject: rej, lines: [] };
      });
    }
    async function cmd(command, expectedCodes) {
      const p = expect(expectedCodes);
      if (process.env.SMTP_DEBUG) console.log('[SMTP >]', command.slice(0, 40));
      socket.write(command + '\r\n');
      const out = await p;
      if (process.env.SMTP_DEBUG) console.log('[SMTP <]', out.line);
      if (!expectedCodes.includes(out.code)) {
        throw new Error(`SMTP 命令 ${command.slice(0, 20)} 期望 ${expectedCodes.join('/')}，实际 ${out.line}`);
      }
      return out;
    }

    (async () => {
      const useStartTls = port !== 465;
      attach(useStartTls ? net.connect(port, host) : tls.connect({ host, port, rejectUnauthorized: true }));
      const greeting = await expect([220]);
      if (greeting.code !== 220) throw new Error(`SMTP 服务不可用：${greeting.line}`);

      await cmd('EHLO kgcheckin', [250]);
      if (useStartTls) {
        await cmd('STARTTLS', [220]);
        const plain = socket;
        plain.removeListener('data', onChunk);
        buffer = '';
        const secure = tls.connect({ socket: plain, servername: host, rejectUnauthorized: true });
        attach(secure);
        await cmd('EHLO kgcheckin', [250]);
      }
      await cmd('AUTH LOGIN', [334]);
      await cmd(Buffer.from(user).toString('base64'), [334]);
      await cmd(Buffer.from(pass).toString('base64'), [235]);
      await cmd(`MAIL FROM:<${user}>`, [250]);
      await cmd(`RCPT TO:<${to}>`, [250, 251]);
      await cmd('DATA', [354]);
      await cmd(body + '\r\n.', [250]);
      await cmd('QUIT', [221]);
      succeed();
    })().catch(fail);
  });
}

export async function sendNotify(title, content, env = process.env) {
  const tasks = [];
  if (env.WECOM_BOT_KEY) tasks.push(['企业微信', () => channels.wecom(title, content, env)]);
  if (env.DINGTALK_BOT_KEY) tasks.push(['钉钉', () => channels.dingtalk(title, content, env)]);
  if (env.FEISHU_BOT_KEY) tasks.push(['飞书', () => channels.feishu(title, content, env)]);
  if (env.YUNHU_BOT_KEY) tasks.push(['云湖', () => channels.yunhu(title, content, env)]);
  if (env.SERVERCHAN_SENDKEY) tasks.push(['Server酱', () => channels.serverchan(title, content, env)]);
  if (env.PUSHPLUS_TOKEN) tasks.push(['PushPlus', () => channels.pushplus(title, content, env)]);
  if (env.TG_BOT_TOKEN && env.TG_CHAT_ID) tasks.push(['Telegram', () => channels.telegram(title, content, env)]);
  if (env.BARK_KEY) tasks.push(['Bark', () => channels.bark(title, content, env)]);
  if (env.DISCORD_WEBHOOK) tasks.push(['Discord', () => channels.discord(title, content, env)]);
  if (env.MAIL_HOST && env.MAIL_USER && env.MAIL_PASS && env.MAIL_TO) tasks.push(['邮箱', () => channels.mail(title, content, env)]);

  if (!tasks.length) {
    log.warn('未配置任何通知渠道，跳过推送');
    return [];
  }
  log.info(`发送通知到 ${tasks.length} 个渠道...`);
  const out = await Promise.allSettled(tasks.map(async ([name, fn]) => ({ name, result: await fn() })));
  const results = [];
  for (const r of out) {
    if (r.status === 'fulfilled') {
      const ok = r.value.result === true;
      results.push({ name: r.value.name, ok, detail: ok ? '' : String(r.value.result) });
      log[ok ? 'ok' : 'error'](`${r.value.name}：${ok ? '成功' : r.value.result}`);
    } else {
      results.push({ name: '未知', ok: false, detail: r.reason?.message || String(r.reason) });
      log.error(`通知发送异常：${r.reason?.message || r.reason}`);
    }
  }
  return results;
}
