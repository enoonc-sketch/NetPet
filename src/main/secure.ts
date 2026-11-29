// 敏感设置加密：用 Electron safeStorage（Windows 上是 DPAPI，绑定当前 Windows 用户）。
// 加密的键：面板密码哈希（lock）、sing-box 路径（vpn）、VPN 连接前的代理备份（vpnProxyBackup）。
// 存储格式：{"$enc":1,"d":"<base64 密文>"}。
// DPAPI 不可用时：lock 强制转为 scrypt 加盐哈希（绝不明文落库）；vpn / vpnProxyBackup 打 $plain 标记，
// 供界面强提醒。旧版遗留的裸明文仍被识别为 plain，用于迁移。
// 局限：DPAPI 防的是“把数据库拷走到别的电脑/别的账户”，挡不住以你的身份运行的程序。
import crypto from 'node:crypto';
export const SENSITIVE_KEYS = ['lock', 'vpn', 'vpnProxyBackup'];

export interface Cipher { available(): boolean; encrypt(s: string): Buffer; decrypt(b: Buffer): string }
export interface LockHash { salt: string; hash: string }

export const isEnc = (v: any) =>
  !!(v && typeof v === 'object' && v.$enc === 1 && typeof v.d === 'string');
export const isPlainMarked = (v: any) =>
  !!(v && typeof v === 'object' && v.$plain === 1 && 'v' in v);

/** 密码统一加盐单向哈希（scrypt），即使 DPAPI 不可用也绝不以明文落库 */
export function hashPassword(pw: string, salt = crypto.randomBytes(16).toString('hex')): LockHash {
  const hash = crypto.scryptSync(pw, salt, 32).toString('hex');
  return { salt, hash };
}
/** 常量时间校验密码 */
export function verifyPassword(pw: string, lock: LockHash | null | undefined): boolean {
  if (!lock || typeof lock.salt !== 'string' || typeof lock.hash !== 'string') return false;
  const a = Buffer.from(crypto.scryptSync(pw, lock.salt, 32).toString('hex'), 'hex');
  const b = Buffer.from(lock.hash, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** 写入前：敏感键加密；lock 强制保证为加盐哈希，绝不允许明文字符串落库 */
export function seal(key: string, v: any, c: Cipher | null): any {
  if (!SENSITIVE_KEYS.includes(key) || v == null) return v;
  const safeVal = key === 'lock' && typeof v === 'string' ? hashPassword(v) : v;
  if (!c || !c.available()) {
    // lock 已经是 scrypt 加盐哈希；vpn / vpnProxyBackup 打 $plain 标记以便界面强提醒
    return key === 'lock' ? safeVal : { $plain: 1, v: safeVal };
  }
  return { $enc: 1, d: c.encrypt(JSON.stringify(safeVal)).toString('base64') };
}
/** 读取后：解密。解不开（换了电脑/账户）时 value=null、failed=true */
export function unseal(key: string, v: any, c: Cipher | null): { value: any; failed: boolean; plain: boolean } {
  if (isPlainMarked(v)) return { value: v.v, failed: false, plain: true };
  if (!isEnc(v)) return { value: v, failed: false, plain: SENSITIVE_KEYS.includes(key) && v != null };
  if (!c || !c.available()) return { value: null, failed: true, plain: false };
  try { return { value: JSON.parse(c.decrypt(Buffer.from(v.d, 'base64'))), failed: false, plain: false }; }
  catch (_) { return { value: null, failed: true, plain: false }; }
}

/** 日志脱敏：屏蔽 Windows/Unix 用户目录路径、UUID、Bearer/Token/Password 字段 */
export function sanitizeLog(msg: string): string {
  return String(msg || '')
    .replace(/[A-Za-z]:\\Users\\[^\\\s"'`]+/gi, '<USER_DIR>')
    .replace(/\/(home|Users)\/[^/\s"'`]+/g, '/$1/<USER>')
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<UUID>')
    .replace(/(password|passwd|token|secret|uuid|auth)["']?\s*[:=]\s*["']?[^\s,"'}]+/gi, '$1=<REDACTED>');
}
