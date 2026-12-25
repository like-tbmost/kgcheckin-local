import { call, cookieOf } from './kgapi.js';
import { refreshAll } from './auth.js';
import { beijingDate, loadCredentials, saveCredentials } from './config.js';
import { log, maskDisplayName, maskIdentifier, summarizeResponse } from './logger.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 单账号完整签到流程 */
export async function checkinOne(user, cfg) {
  const safeId = maskIdentifier(user.userid);
  const result = {
    userid: safeId,
    nickname: safeId,
    status: '失败',
    listen: '未知',
    vipClaim: '0/0',
    vipExpiry: '未知',
    error: '',
    ok: false,
  };

  const errors = [];
  const headers = { cookie: cookieOf(user) };

  // 1. 校验登录态
  let detail;
  try {
    detail = await call('user_detail', { ...headers, timestrap: Date.now() }, 1);
  } catch (err) {
    result.error = `账号信息请求失败：${err.message}`;
    errors.push(result.error);
    return finish(result, errors);
  }
  if (detail?.body?.data?.nickname == null) {
    result.error = 'token 过期或账号不存在，请重新扫码登录';
    result.listen = '账号失效';
    errors.push(`${safeId}: ${result.error}`);
    return finish(result, errors);
  }
  result.nickname = maskDisplayName(detail.body.data.nickname);
  log.title(`${result.nickname} 开始签到`);

  // 2. 听歌领取
  try {
    const listen = await call('youth_listen_song', { ...headers, timestrap: Date.now() }, 1);
    const body = listen?.body || {};
    if (body.status === 1) {
      result.listen = '成功';
      log.ok(`${result.nickname} 听歌领取成功`);
    } else if (body.error_code === 130012) {
      result.listen = '今日已领取';
      log.ok(`${result.nickname} 今日已领取`);
    } else {
      result.listen = '失败';
      errors.push(`${result.nickname} 听歌领取：${JSON.stringify(summarizeResponse(body))}`);
      log.error(`${result.nickname} 听歌领取失败：${body.error_code ?? body.status}`);
    }
  } catch (err) {
    result.listen = '失败';
    errors.push(`${result.nickname} 听歌领取异常：${err.message}`);
    log.error(`${result.nickname} 听歌领取异常：${err.message}`);
  }

  // 3. 广告 VIP 领取（最多 8 次，成功间隔可配置）
  let claimCount = 0;
  let claimTotal = 0;
  for (let i = 1; i <= 8; i++) {
    try {
      const ad = await call('youth_vip', { ...headers, timestrap: Date.now() }, 1);
      const body = ad?.body || {};
      claimTotal = i;
      if (body.status === 1) {
        claimCount++;
        log.ok(`${result.nickname} 第 ${i} 次领取成功`);
        if (i < 8 && cfg.claimIntervalMs > 0) await sleep(cfg.claimIntervalMs);
      } else if (body.error_code === 30002) {
        log.info(`${result.nickname} 今日次数已用光`);
        break;
      } else {
        errors.push(`${result.nickname} 第 ${i} 次领取：${JSON.stringify(summarizeResponse(body))}`);
        log.error(`${result.nickname} 第 ${i} 次领取失败：${body.error_code ?? body.status}`);
        break;
      }
    } catch (err) {
      claimTotal = i;
      errors.push(`${result.nickname} 第 ${i} 次领取异常：${err.message}`);
      log.error(`${result.nickname} 第 ${i} 次领取异常：${err.message}`);
      break;
    }
  }
  result.vipClaim = `${claimCount}/${claimTotal}`;

  // 4. 查询 VIP 到期时间
  try {
    const vip = await call('user_vip_detail', { ...headers, timestrap: Date.now() }, 1);
    const list = vip?.body?.data?.busi_vip;
    if (vip?.body?.status === 1 && Array.isArray(list) && list.length > 0) {
      result.vipExpiry = list[0].vip_end_time || '未知';
      log.info(`${result.nickname} VIP 到期：${result.vipExpiry}`);
    } else {
      errors.push(`${result.nickname} 查询 VIP 详情：${JSON.stringify(summarizeResponse(vip?.body))}`);
      log.error(`${result.nickname} 获取 VIP 详情失败`);
    }
  } catch (err) {
    errors.push(`${result.nickname} 查询 VIP 详情异常：${err.message}`);
    log.error(`${result.nickname} 查询 VIP 详情异常：${err.message}`);
  }

  return finish(result, errors);
}

function finish(result, errors) {
  if (errors.length) {
    result.error = errors.join('；');
    result.status = result.listen === '账号失效' ? '失败' : '部分失败';
    result.ok = false;
  } else {
    result.status = result.vipClaim.startsWith('0/') ? '今日已领取' : '成功';
    result.ok = true;
  }
  return result;
}

/** 并发池执行所有账号签到 */
export async function runCheckin(cfg) {
  const { users } = loadCredentials(cfg);
  const active = users.filter((u) => u.token && !u.disabled);
  if (!active.length) {
    throw new Error('没有可用账号，请先运行扫码登录：node src/cli.js qr');
  }

  await refreshAll(users, cfg);

  log.info(`开始签到，共 ${active.length} 个账号，并发度 ${cfg.concurrency}`);
  const results = [];
  let idx = 0;
  await Promise.all(Array.from({ length: Math.min(cfg.concurrency, active.length) }, async () => {
    while (idx < active.length) {
      const user = active[idx++];
      try {
        const r = await checkinOne(user, cfg);
        results.push(r);
        user.lastCheckin = new Date().toISOString();
        user.lastError = r.error || '';
      } catch (err) {
        results.push({
          userid: maskIdentifier(user.userid),
          nickname: maskIdentifier(user.userid),
          status: '失败', listen: '异常', vipClaim: '0/0', vipExpiry: '未知',
          error: err.message, ok: false,
        });
        user.lastError = err.message;
      }
    }
  }));

  saveCredentials(cfg, users);

  const date = beijingDate();
  const successCount = results.filter((r) => r.ok).length;
  const report = buildReport(date, results, successCount);
  return { date, results, report, successCount, failedCount: results.length - successCount };
}

export function buildReport(date, results, successCount) {
  const title = `酷狗签到${successCount === results.length ? '成功' : '异常'} ${date}`;
  let content = `📅 日期: ${date}\n`;
  content += `📊 账号数: ${results.length}\n`;
  content += `✅ 成功: ${successCount}  ❌ 异常: ${results.length - successCount}\n`;
  for (const r of results) {
    content += `\n【${r.nickname}】\n`;
    content += `  🎵 听歌领取: ${r.listen}\n`;
    content += `  🎁 VIP领取: ${r.vipClaim} 次\n`;
    content += `  ⏰ VIP到期: ${r.vipExpiry}\n`;
    if (r.error) content += `  ⚠️ 错误: ${r.error}\n`;
  }
  return { title, content };
}
