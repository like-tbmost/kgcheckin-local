/**
 * 精简版酷狗 API 入口（源自 MakcRe/KuGouMusicApi，仅保留签到所需模块）
 * 直接以函数调用方式使用，不启动 HTTP 服务、不占用 3000 端口。
 */
const path = require('node:path');
const { createRequest } = require('./util/request');
const { cookieToJson } = require('./util');

const MODULES = [
  'user_detail',
  'login_token',
  'youth_listen_song',
  'youth_vip',
  'user_vip_detail',
  'login_qr_key',
  'login_qr_check',
  'login_cellphone',
  'captcha_sent',
];

const api = { createRequest };

for (const name of MODULES) {
  const fn = require(path.join(__dirname, 'module', name + '.js'));
  api[name] = (params = {}) => {
    const data = { ...params };
    if (typeof data.cookie === 'string') data.cookie = cookieToJson(data.cookie);
    return fn({ ...data, cookie: data.cookie || {} }, (...args) => createRequest(...args));
  };
}

module.exports = api;
