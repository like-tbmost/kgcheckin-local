const SENSITIVE_KEYS = new Set([
  'token', 'vip_token', 'viptoken', 'cookie', 'authorization', 'pat', 'gh_token',
  'userinfo', 'password', 'code', 'mobile', 'phone', 'qrcode', 'key', 'sendkey', 'webhook',
]);
const DISPLAY_NAME_KEYS = new Set(['nickname', 'username', 'display_name', 'displayname']);
const IDENTIFIER_KEYS = new Set(['userid', 'user_id', 'uid', 'kguid', 'kugouid']);

const enableColor = Boolean(process.stdout.isTTY) && !process.env.NO_COLOR;
const paint = (code, text) => (enableColor ? `\x1b[${code}m${text}\x1b[0m` : String(text));

export const log = {
  info: (...a) => console.log(paint(36, '[INFO]'), ...a),
  ok: (...a) => console.log(paint(32, '[OK]'), ...a),
  warn: (...a) => console.log(paint(33, '[WARN]'), ...a),
  error: (...a) => console.error(paint(31, '[ERR]'), ...a),
  title: (...a) => console.log(paint(35, '[KG]'), ...a),
};

export function sanitizeString(value) {
  return String(value)
    .replace(/(github_pat_[A-Za-z0-9_]+|gh[pousr]_[A-Za-z0-9]{20,})/g, '[REDACTED]')
    .replace(/(?<!\d)(1[3-9]\d{9})(?!\d)/g, (p) => `${p.slice(0, 2)}*******${p.slice(-2)}`);
}

export function maskDisplayName(value) {
  const chars = Array.from(String(value ?? ''));
  if (chars.length === 0) return '';
  if (chars.length === 1) return `${chars[0]}********`;
  if (chars.length === 2) return `${chars[0]}********${chars[1]}`;
  return `${chars.slice(0, 2).join('')}********${chars[chars.length - 1]}`;
}

export function maskIdentifier(value) {
  const chars = Array.from(String(value ?? ''));
  if (chars.length === 0) return '';
  if (chars.length <= 2) return '*'.repeat(chars.length);
  if (chars.length <= 6) return `${chars[0]}***${chars[chars.length - 1]}`;
  return `${chars.slice(0, 3).join('')}***${chars.slice(-2).join('')}`;
}

export function sanitizeForLog(value, depth = 0) {
  if (value == null) return value;
  if (typeof value !== 'object') return typeof value === 'string' ? sanitizeString(value) : value;
  if (depth >= 4) return '[Object]';
  if (Array.isArray(value)) return value.slice(0, 20).map((v) => sanitizeForLog(v, depth + 1));
  return Object.fromEntries(Object.entries(value).map(([key, val]) => {
    const k = String(key).toLowerCase();
    if (SENSITIVE_KEYS.has(k)) return [key, '[REDACTED]'];
    if (IDENTIFIER_KEYS.has(k)) return [key, maskIdentifier(val)];
    if (DISPLAY_NAME_KEYS.has(k)) return [key, maskDisplayName(val)];
    return [key, sanitizeForLog(val, depth + 1)];
  }));
}

export function summarizeResponse(resp) {
  const safe = sanitizeForLog(resp);
  if (!safe || typeof safe !== 'object') return safe;
  const out = {};
  for (const k of ['status', 'code', 'error_code', 'errcode', 'error', 'msg', 'message']) {
    if (safe[k] !== undefined) out[k] = safe[k];
  }
  if (safe.data && typeof safe.data === 'object') {
    out.data = {};
    for (const k of ['status', 'code', 'error_code', 'msg', 'nickname', 'userid']) {
      if (safe.data[k] !== undefined) out.data[k] = safe.data[k];
    }
  }
  return Object.keys(out).length ? out : safe;
}

