import { app, Menu, dialog, powerMonitor, screen, session, safeStorage, Notification, globalShortcut } from 'electron';
import * as secure from './secure';
import path from 'node:path';
import fs from 'node:fs';
import { collect, stopCollector } from './collect';
import { initLog, log } from './logger';
import * as db from './db';
import * as security from './security';
import * as fullscreen from './fullscreen';
import * as netmon from './netmon';
import * as vpn from './vpn';
import * as drivers from './drivers';
import * as diskopt from './diskopt';
import * as defender from './defender';
import { DEFAULTS } from './defaults';
import { createWindowManager } from './windows';
import { createScheduler } from './scheduler';
import { setupIpc } from './ipc';
import { normalizeHotkey, normalizeProcHotkey } from '../shared/hotkey';
import { setLang, resolveLang, t } from '../shared/i18n';

app.setPath('userData', path.join(app.getPath('appData'), 'NetPet'));
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit();

/* 启动保护：每次启动先写一个标记，等宠物窗口真正画出来、采样跑起来后再删除。
   如果上次启动没完成（卡死/崩溃），这次自动进入安全模式（关闭硬件加速、3D 和所有可选监控及自动改系统功能）。 */
const userDir = app.getPath('userData');
const flagPath = path.join(userDir, 'starting.flag');
const safeFile = path.join(userDir, 'safe.mode');
let SAFE = false, startOk = false;
if (gotLock) {
  try { fs.mkdirSync(userDir, { recursive: true }); } catch (_) {}
  initLog(path.join(userDir, 'logs'));
  const auto = fs.existsSync(flagPath);
  if (auto) { try { fs.writeFileSync(safeFile, '1'); } catch (_) {} }
  SAFE = process.argv.includes('--safe') || auto || fs.existsSync(safeFile);
  try { fs.writeFileSync(flagPath, String(Date.now())); } catch (_) {}
  if (SAFE) app.disableHardwareAcceleration();
  log(`启动 v${app.getVersion()} electron=${process.versions.electron} 安全模式=${SAFE}`);
  process.on('uncaughtException', (e: any) => log('uncaughtException ' + ((e && e.stack) || e)));
  process.on('unhandledRejection', (e: any) => log('unhandledRejection ' + ((e && e.stack) || e)));
}
const startedAt = Date.now();

// 所有系统信息采集都走独立的采集进程（见 collector.ts），主进程不直接调用 systeminformation
const si: any = {
  networkStats: () => collect('networkStats', 6000),
  networkConnections: () => collect('networkConnections', 15000),
  networkInterfaces: () => collect('networkInterfaces', 20000),
  currentLoad: () => collect('currentLoad', 6000),
  cpuTemperature: () => collect('cpuTemperature', 10000),
  fsSize: () => collect('fsSize', 10000),
  graphics: () => collect('graphics', 20000),
  battery: () => collect('battery', 8000),
  processes: () => collect('processes', 15000)
};

/* ---------- 设置与加密 ---------- */
let S: any = structuredClone(DEFAULTS);
const R: any = { paused: false, dnd: false, passthrough: false, userHidden: false, fsHidden: false, resetShowUntil: 0 };
const cipher: secure.Cipher = {
  available: () => { try { return safeStorage.isEncryptionAvailable(); } catch (_) { return false; } },
  encrypt: (s) => safeStorage.encryptString(s),
  decrypt: (b) => safeStorage.decryptString(b)
};
const ENC = { available: false, failed: [] as string[] };
const save = (...keys: string[]) => {
  try { db.saveSettings(Object.fromEntries(keys.map((k) => [k, secure.seal(k, ctx.S[k], cipher)]))); } catch (_) {}
};
const notify = (title: string, body: string) => {
  if (R.dnd) return;
  try { if (Notification.isSupported()) new Notification({ title, body }).show(); } catch (_) {}
};

function syncLanguage() {
  const lang = resolveLang(ctx.S.language, app.getLocale());
  setLang(lang);
  ctx.lang = lang;
  return lang;
}

function loadSettings() {
  const o: any = db.loadSettings();
  ENC.available = cipher.available();
  ENC.failed = [];
  const migrate: string[] = [];
  for (const k of secure.SENSITIVE_KEYS) {
    if (!(k in o)) continue;
    const r = secure.unseal(k, o[k], cipher);
    if (r.failed) {
      ENC.failed.push(k);
      delete o[k];
      log(`敏感设置 ${k} 无法解密（数据库可能来自别的电脑或账户），已重置`);
    } else {
      o[k] = r.value;
      if (r.plain && ENC.available) migrate.push(k);
    }
  }
  S = {
    ...structuredClone(DEFAULTS),
    ...o,
    quota: { ...DEFAULTS.quota, ...(o.quota || {}) },
    newProc: { ...DEFAULTS.newProc, ...(o.newProc || {}) },
    remind: { ...DEFAULTS.remind, ...(o.remind || {}) },
    memTrim: { ...DEFAULTS.memTrim, ...(o.memTrim || {}) },
    vpn: { ...DEFAULTS.vpn, ...(o.vpn || {}) },
    privacy: { ...DEFAULTS.privacy, ...(o.privacy || {}) },
    anim: { ...DEFAULTS.anim, ...(o.anim || {}) },
    speedAlert: { ...DEFAULTS.speedAlert, ...(o.speedAlert || {}) },
    look: { ...DEFAULTS.look, ...(o.look || {}) },
    focus: { ...DEFAULTS.focus, ...(o.focus || {}) },
    weekly: { ...DEFAULTS.weekly, ...(o.weekly || {}) },
    diskAuto: { ...DEFAULTS.diskAuto, ...(o.diskAuto || {}) },
    defSched: { ...DEFAULTS.defSched, ...(o.defSched || {}) },
    power: { ...DEFAULTS.power, ...(o.power || {}) }
  };
  ctx.S = S;
  syncLanguage();
  if (SAFE) {
    S.memTrim = { ...S.memTrim, auto: false, sched: 0 };
    S.privacy = { ...S.privacy, hw: false, conn: false, dns: false, proc: false, health: false, fullscreenHide: false, probe: false };
    S.diskAuto = { ...S.diskAuto, on: false };
    S.defSched = { ...S.defSched, on: false };
    S.power = { ...S.power, guard: false, saver: false };
  }
  if (migrate.length) {
    save(...migrate);
    log('已把旧版明文敏感设置改为加密保存：' + migrate.join(','));
  }
  if (ENC.failed.includes('lock')) {
    setTimeout(() => notify(t('n.lockLost.t'), t('n.lockLost.b')), 3000);
  }
}

/* ---------- 全局快捷键管理 ---------- */
let regPetHk = '', regProcHk = '';
function applyHotkeys() {
  if (regPetHk) { try { globalShortcut.unregister(regPetHk); } catch (_) {} regPetHk = ''; }
  if (regProcHk) { try { globalShortcut.unregister(regProcHk); } catch (_) {} regProcHk = ''; }
  const petHk = normalizeHotkey(ctx.S.hotkey);
  if (petHk) {
    try {
      ctx.hotkeyOk = globalShortcut.register(petHk, () => { if (win) win.togglePetVisibility(); });
      if (ctx.hotkeyOk) regPetHk = petHk;
    } catch (_) { ctx.hotkeyOk = false; }
  } else {
    ctx.hotkeyOk = true;
  }
  const procHk = normalizeProcHotkey(ctx.S.procHotkey);
  if (procHk && procHk !== regPetHk) {
    try {
      ctx.procHotkeyOk = globalShortcut.register(procHk, () => { if (win) win.openDashboard('pm'); });
      if (ctx.procHotkeyOk) regProcHk = procHk;
    } catch (_) { ctx.procHotkeyOk = false; }
  } else {
    ctx.procHotkeyOk = !procHk;
  }
}

// 共享上下文：windows / scheduler / ipc 三个模块的唯一数据源
const ctx: any = {
  S, R, SAFE, ENC, userDir, flagPath, safeFile, save, log,
  unlocked: false, quitting: false, petReady: false,
  startedAt, si, DEFAULTS, maybeClearFlag,
  lang: 'zh', syncLanguage, applyHotkeys,
  hotkeyOk: true, procHotkeyOk: true,
  powerAuto: { cooling: false, saver: false }
};

function maybeClearFlag(n: number) {
  if (!startOk && ctx.petReady && n >= 2) {
    startOk = true;
    try { fs.unlinkSync(flagPath); } catch (_) {}
    log('启动完成');
  }
}

let win: any = null, sched: any = null;

/* ---------- 生命周期与安全加固 ---------- */
app.on('web-contents-created', (_e, c) => {
  c.on('will-navigate', (e) => e.preventDefault());
  c.on('will-attach-webview', (e) => e.preventDefault());
  c.setWindowOpenHandler(() => ({ action: 'deny' }));
});

app.whenReady().then(() => {
  if (!gotLock) return;
  session.defaultSession.setPermissionRequestHandler((_w, _p, cb) => cb(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
  Menu.setApplicationMenu(null);
  log('应用就绪');

  const st = db.init(path.join(app.getPath('userData'), 'data'));
  log('数据库 ' + (st.ok ? '正常' : '不可用 ' + st.error) + (st.recovered ? '（已重建）' : ''));
  loadSettings();
  if (st.ok) { try { db.prune(ctx.S.retentionDays); } catch (_) {} }

  // 模块装配顺序：窗口 → 调度器 → IPC → 快捷键
  win = createWindowManager(ctx);
  sched = createScheduler(ctx, win);
  setupIpc(ctx, win, sched);
  applyHotkeys();

  vpn.init({
    log,
    getBackup: () => ctx.S.vpnProxyBackup || null,
    setBackup: (b) => { ctx.S.vpnProxyBackup = b; save('vpnProxyBackup'); },
    onChange: () => {
      win.refreshMenu();
      const s = vpn.status();
      win.sendDash('vpn', s);
      if (s.state === 'error' && s.error) notify(t('n.vpnDown'), s.error);
      delete ctx.S.baselines.proxy;
    }
  });
  vpn.recoverProxy().catch(() => {});

  win.createPet();
  win.createTray();
  sched.start();

  const onDisplayChanged = () => { log('显示器变化，检查宠物位置'); win.ensurePetVisible(); };
  screen.on('display-added', onDisplayChanged);
  screen.on('display-removed', onDisplayChanged);
  screen.on('display-metrics-changed', onDisplayChanged);
  powerMonitor.on('suspend', () => db.flush());
  powerMonitor.on('shutdown', () => { try { db.flush(); save('growth'); } catch (_) {} });
  powerMonitor.on('resume', () => { sched.onResume(); win.ensurePetVisible(); });

  if (!st.ok) {
    dialog.showMessageBox({ type: 'warning', title: 'NetPet', message: t('dlg.dbBad'), detail: t('dlg.dbBad.d', { e: st.error }) });
  } else if (st.recovered) {
    dialog.showMessageBox({ type: 'warning', title: 'NetPet', message: t('dlg.dbRec'), detail: t('dlg.dbRec.d') });
  }

  if (!ctx.S.onboarded) win.openDashboard('pri');
  else if (SAFE) {
    notify(t('n.safe.t'), t('n.safe.b'));
    win.openDashboard();
  }

  if (process.env.NETPET_TEST) {
    (global as any).__np = {
      openDashboard: (...a: any[]) => win.openDashboard(...a),
      togglePanel: () => win.togglePanel(),
      applyPatch: (p: any) => sched.applyPatch(p),
      setRuntime: (p: any) => sched.setRuntime(p),
      resetPet: () => win.resetPet(),
      ensurePetVisible: () => win.ensurePetVisible(),
      wins: () => ({ pet: win.getPet(), dash: win.getDash(), panel: win.getPanel() }),
      S: () => ctx.S,
      M: sched.M,
      runHealth: () => sched.runHealth()
    };
  }
});

app.on('second-instance', () => { if (win) win.openDashboard(); });
app.on('window-all-closed', () => { /* 常驻托盘 */ });

let quitDone = false;
app.on('child-process-gone', (_e, d) => log(`子进程退出 type=${d.type} reason=${d.reason}`));
app.on('before-quit', (e) => {
  if (quitDone) return;
  e.preventDefault();
  quitDone = true;
  ctx.quitting = true;
  try { globalShortcut.unregisterAll(); } catch (_) {}
  if (sched) sched.stop();
  if (win) win.stopTimers();
  save('growth');
  fullscreen.stop();
  netmon.stop();
  security.killAll();
  drivers.killAll();
  diskopt.cancel();
  defender.stopWaiting();
  vpn.stop().catch(() => {}).finally(() => stopCollector().finally(() => {
    db.close();
    log('正常退出');
    app.quit();
  }));
});
