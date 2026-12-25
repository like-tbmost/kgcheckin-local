import { createRequire } from 'node:module';
import { log, summarizeResponse } from './logger.js';

const require = createRequire(import.meta.url);
const api = require('../vendor/api/index.js');

export function cookieOf(user) {
  return { token: user.token, userid: user.userid };
}

/**
 * 进程内调用酷狗 API（无 HTTP 服务、无端口、无子进程）
 * 仅对网络/超时层错误（status 502）重试；业务错误原样返回，不重试。
 */
export async function call(name, params = {}, retries = 2) {
  if (typeof api[name] !== 'function') throw new Error(`未知 API 模块：${name}`);
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await api[name](params);
    } catch (err) {
      lastErr = err;
      const status = err?.status;
      const isNetwork = status === 502 && !err?.body?.error_code;
      if (!isNetwork || attempt === retries) {
        throw Object.assign(new Error(`API ${name} 失败：${err?.body?.msg || err?.message || '未知错误'}`), {
          payload: summarizeResponse(err),
        });
      }
      log.warn(`[api] ${name} 网络异常，${(attempt + 1) * 1000}ms 后重试：${err?.body?.msg || err?.message}`);
      await new Promise((r) => setTimeout(r, (attempt + 1) * 1000));
    }
  }
  throw lastErr;
}

export const apiNames = Object.keys(api).filter((k) => k !== 'createRequest');
