// 默认设置（从 main.ts 抽出：tests/unit.ts 的“默认不联网”回归守卫也要引用同一份 DEFAULTS）。
export const DEFAULTS = {
  compact: false,
  privacy: { net: true, hw: true, conn: false, dns: false, proc: false, health: false, fullscreenHide: false, probe: false },
  pet: 'cat', alwaysOnTop: true, bounds: null, retentionDays: 30, memAlert: 90,
  anim: { DOWNLOAD: true, UPLOAD: true, TIRED: true, HOT: true, SWEAT: true, WARNING: true },
  memTrim: { auto: false, threshold: 90, skipFg: true }, lastTrim: null,
  quota: { gb: 0, notified: 0, month: '' }, lastSelfUpd: null, newProc: { on: false, learnUntil: 0, known: [] as string[] }, remind: { sit: 0, water: 0 },
  lock: null, onboarded: false, growth: { xp: 0 }, baselines: {},
  vpn: { exe: '', config: '', sysProxy: true }, vpnProxyBackup: null, lastUpdateCheck: null
};
