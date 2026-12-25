import { call, cookieOf } from './kgapi.js';
import { saveCredentials } from './config.js';
import { log, maskIdentifier, summarizeResponse } from './logger.js';

/** 刷新单个账号的酷狗 token（不限制星期几，每次签到前静默执行） */
export async function refreshOne(user, cfg) {
  try {
    const res = await call('login_token', { cookie: cookieOf(user) }, 1);
    const body = res?.body || {};
    if (body.status === 1 && body.data?.token && body.data.token !== user.token) {
      return { ok: true, token: body.data.token, userid: body.data.userid || user.userid };
    }
    return {
      ok: false,
      unchanged: body.status === 1,
      reason: body.status === 1 ? 'token 未变化' : `刷新返回 status=${body.status}, error_code=${body.error_code ?? '-'}`,
    };
  } catch (err) {
    return { ok: false, reason: err.message };
  }
}

/** 并发刷新所有账号并原子写回凭据；单个失败不影响其他账号与签到 */
export async function refreshAll(users, cfg, { force = false } = {}) {
  if (!force && !cfg.refreshOnEveryRun) return [];
  const active = users.filter((u) => u.token && !u.disabled);
  if (!active.length) return [];

  log.info(`静默刷新 ${active.length} 个账号的 token...`);
  const results = [];
  let dirty = false;

  const pool = Math.max(1, cfg.concurrency);
  let idx = 0;
  await Promise.all(Array.from({ length: Math.min(pool, active.length) }, async () => {
    while (idx < active.length) {
      const user = active[idx++];
      const r = await refreshOne(user, cfg);
      results.push({ userid: user.userid, ...r });
      if (r.ok && r.token) {
        user.token = r.token;
        user.lastRefresh = new Date().toISOString();
        user.lastError = '';
        dirty = true;
        log.ok(`${maskIdentifier(user.userid)} token 已刷新并保存`);
      } else if (!r.unchanged) {
        log.warn(`${maskIdentifier(user.userid)} 刷新未成功（不影响继续签到）：${r.reason}`);
      }
    }
  }));

  if (dirty) saveCredentials(cfg, users);
  return results;
}
