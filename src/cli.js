#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { loadConfig, loadCredentials, ROOT } from './config.js';
import { apiNames, call, cookieOf } from './kgapi.js';
import { runCheckin } from './checkin.js';
import { qrCommand } from './qrlogin.js';
import { smsCommand } from './smslogin.js';
import { sendNotify } from './notify.js';
import { log, maskIdentifier } from './logger.js';

const usage = `
用法：node src/cli.js <命令> [参数]

  checkin                   执行签到（每日静默刷新 token + 多账号并发）
  qr [gen|wait|all]         二维码登录（默认 all：生成后立即并行等待）
      --count=N             一次生成 N 个二维码（默认 1，最多 10）
      --replace             替换凭据中已有账号（默认追加/更新）
      --timeout=秒          等待扫码超时（默认 180 秒）
      --no-ascii            不在终端打印字符二维码
  sms send <手机号>          发送短信验证码
  sms login <手机号> <验证码>  手机号登录并保存凭据
  status                    查看已保存账号与配置状态
  notify-test               向已配置渠道发送一条测试通知
  test                      本地自检（依赖、配置、API 模块）
`;

async function main() {
  const [cmd = 'checkin', ...args] = process.argv.slice(2);
  if (['-h', '--help', 'help'].includes(cmd)) { console.log(usage); return; }

  const cfg = loadConfig();

  switch (cmd) {
    case 'checkin': {
      const { date, report, results, successCount, failedCount } = await runCheckin(cfg);
      fs.writeFileSync(path.join(cfg.dataDir, 'last-report.json'), JSON.stringify({ date, results }, null, 2), 'utf8');
      log.title(`\n${report.title}：${successCount}/${results.length} 成功，${failedCount} 异常`);
      console.log(report.content);
      try { await sendNotify(report.title, report.content, cfg.notify); }
      catch (e) { log.warn(`通知发送异常：${e.message}`); }
      if (successCount === 0) process.exitCode = 1;
      return;
    }
    case 'qr': {
      const mode = ['gen', 'wait'].includes(args[0]) ? args.shift() : 'all';
      await qrCommand(cfg, mode, args);
      return;
    }
    case 'sms': {
      const action = args.shift();
      await smsCommand(cfg, action, args[0], args[1]);
      return;
    }
    case 'status': {
      const { users, file } = loadCredentials(cfg);
      console.log(`配置文件：${cfg.configFile}`);
      console.log(`凭据文件：${file}`);
      console.log(`账号数量：${users.length}`);
      for (const u of users) {
        console.log(`  - ${maskIdentifier(u.userid)}  最近刷新=${u.lastRefresh || '-'}  最近签到=${u.lastCheckin || '-'}  最近错误=${u.lastError || '无'}`);
      }
      console.log(`并发度=${cfg.concurrency}  领取间隔=${cfg.claimIntervalMs}ms  每日静默刷新=${cfg.refreshOnEveryRun ? '开' : '关'}`);
      console.log(`通知渠道：${Object.entries(cfg.notify).filter(([, v]) => v).map(([k]) => k).join(', ') || '未配置'}`);
      return;
    }
    case 'notify-test': {
      const title = '酷狗签到 · 通知测试';
      const content = `✅ 这是一条来自 kgcheckin-local 的测试通知\n📅 时间：${new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })}`;
      const res = await sendNotify(title, content, cfg.notify);
      if (!res.length) log.warn('请先在 config.json 或环境变量中配置至少一个通知渠道');
      return;
    }
    case 'test': {
      log.info('本地自检...');
      log.ok(`API 模块：${apiNames.length} 个（${apiNames.join(', ')}）`);
      const { users } = loadCredentials(cfg);
      log.ok(`凭据文件正常，账号数：${users.length}`);
      log.ok(`配置文件正常：${cfg.configFile}`);
      if (users.length) {
        log.info('尝试校验第一个账号的登录态...');
        const res = await call('user_detail', { ...cookieOf(users[0]), timestrap: Date.now() }, 0);
        const nick = res?.body?.data?.nickname;
        log[nick ? 'ok' : 'warn'](nick ? `登录态有效：${nick}` : `登录态已失效：${JSON.stringify(res?.body?.status)}，请重新运行 qr 登录`);
      }
      return;
    }
    default:
      console.error(`未知命令：${cmd}`);
      console.log(usage);
      process.exitCode = 1;
  }
}

main().catch((err) => {
  log.error(err?.message || String(err));
  if (process.env.DEBUG) console.error(err);
  process.exit(1);
});
