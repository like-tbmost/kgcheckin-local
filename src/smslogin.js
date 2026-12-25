import { call } from './kgapi.js';
import { loadCredentials, saveCredentials, upsertUsers } from './config.js';
import { log, maskIdentifier, summarizeResponse } from './logger.js';

export async function smsCommand(cfg, action, phone, code) {
  if (!phone) throw new Error('缺少手机号，用法：node src/cli.js sms send <手机号> 或 sms login <手机号> <验证码>');

  if (action === 'send') {
    const res = await call('captcha_sent', { mobile: phone }, 2);
    if (res?.body?.status === 1) {
      log.ok('验证码已发送，请查收短信后运行：node src/cli.js sms login <手机号> <验证码>');
      return true;
    }
    throw new Error(`发送验证码失败：${JSON.stringify(summarizeResponse(res?.body))}`);
  }

  if (action === 'login') {
    if (!code) throw new Error('缺少验证码');
    const res = await call('login_cellphone', { mobile: phone, code }, 2);
    const body = res?.body || {};
    if (body.status === 1 && body.data?.token && body.data?.userid) {
      const { users } = loadCredentials(cfg);
      const merged = upsertUsers(users, [{ userid: String(body.data.userid), token: String(body.data.token) }], true);
      saveCredentials(cfg, merged);
      log.ok(`手机号登录成功，userid ${maskIdentifier(body.data.userid)}，凭据已保存`);
      return true;
    }
    if (body.error_code === 34175) throw new Error('该手机号绑定多个账号，无法用手机号登录，请改用扫码登录');
    throw new Error(`手机号登录失败：${JSON.stringify(summarizeResponse(body))}`);
  }

  throw new Error(`未知操作：${action}`);
}
