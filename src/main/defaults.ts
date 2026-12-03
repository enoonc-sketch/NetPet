// 默认设置（与 tests/unit.ts 的“默认不联网”与“默认不自动修改系统”守卫共享同一份 DEFAULTS）。
import { DEFAULT_HOTKEY } from '../shared/hotkey';
import { DEFAULT_LOOK } from '../shared/wardrobe';
import { FOCUS_DEFAULT } from './focus';
import { SPEED_ALERT_DEFAULT } from './speedalert';
import { POWER_DEFAULT } from './power';

export const DEFAULTS = {
  compact: false,
  privacy: { net: true, hw: true, conn: false, dns: false, proc: false, health: false, fullscreenHide: false, probe: false },
  pet: 'cat',
  alwaysOnTop: true,
  bounds: null as { x: number; y: number; width: number; height: number } | null,
  retentionDays: 30,
  memAlert: 90,
  anim: { DOWNLOAD: true, UPLOAD: true, TIRED: true, HOT: true, SWEAT: true, WARNING: true },
  memTrim: { auto: false, threshold: 90, skipFg: true, sched: 0, exclude: [] as string[] },
  lastTrim: null as any,
  quota: { gb: 0, notified: 0, month: '' },
  lastSelfUpd: null as any,
  newProc: { on: false, learnUntil: 0, known: [] as string[] },
  remind: { sit: 0, water: 0 },
  lock: null as string | null,
  onboarded: false,
  welcomed: false,
  growth: { xp: 0 },
  baselines: {} as Record<string, any>,
  vpn: { exe: '', config: '', sysProxy: true },
  vpnProxyBackup: null as any,
  lastUpdateCheck: null as any,
  // v1.4+ / v1.5+ / v1.6 Pro
  hotkey: DEFAULT_HOTKEY,
  procHotkey: '',
  language: 'auto' as 'auto' | 'zh' | 'en',
  speedAlert: { ...SPEED_ALERT_DEFAULT },
  look: { ...DEFAULT_LOOK },
  focus: { ...FOCUS_DEFAULT },
  weekly: { on: true, last: '' },
  diskAuto: { on: false, last: 0, lastTry: 0 },
  defSched: { on: false, last: 0, lastTry: 0 },
  power: { ...POWER_DEFAULT },
  powerBackup: null as any,
  lastDrvOnline: null as any
};
