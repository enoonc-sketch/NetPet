import { app, Menu, dialog, powerMonitor, screen, session, safeStorage, Notification } from 'electron';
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
import { DEFAULTS } from './defaults';
import { createWindowManager } from './windows';
import { createScheduler } from './scheduler';
import { setupIpc } from './ipc';

app.setPath('userData', path.join(app.getPath('appData'), 'NetPet'));
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit();

/* 启动保护：每次启动先写一个标记，等宠物窗口真正画出来、采样跑起来后再删除。
   如果上次启动没完成（卡死/崩溃），这次自动进入安全模式（关闭硬件加速、3D 和所有可选监控）。 */
const userDir = app.getPath('userData');
const flagPath = path.join(userDir, 'starting.flag');
const safeFile = path.join(userDir, 'safe.mode');
let SAFE = false, startOk = false;
if (gotLock) {
  try { fs.mkdirSync(userDir, { recursive: true }); } catch (_) {}
  initLog(path.join(userDir, 'logs'));
  // 上次没启动成功 → 进入安全模式，并一直保持，直到用户在面板里点“重启并退出安全模式”（避免又回到会卡死的配置）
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
  networkStats: () => collect('networkStats', 6000), networkConnections: () => collect('networkConnections', 15000), networkInterfaces: () => collect('networkInterfaces', 20000),
  currentLoad: () => collect('currentLoad', 6000), cpuTemperature: () => collect('cpuTemperature', 10000), fsSize: () => collect('fsSize', 10000),
  graphics: () => collect('graphics', 20000), battery: () => collect('battery', 8000), processes: () => collect('processes', 15000)
};

/* ---------- 设置 ---------- */
let S: any = structuredClone(DEFAULTS);
const R: any = { paused: false, dnd: false, passthrough: false, userHidden: false, fsHidden: false, resetShowUntil: 0 };
const cipher: secure.Cipher = {
  available: () => { try { return safeStorage.isEncryptionAvailable(); } catch (_) { return false; } },
  encrypt: (s) => safeStorage.encryptString(s), decrypt: (b) => safeStorage.decryptString(b)
};
const ENC = { available: false, failed: [] as string[] }; // 给隐私页显示
const save = (...keys: string[]) => { try { db.saveSettings(Object.fromEntries(keys.map((k) => [k, secure.seal(k, S[k], cipher)]))); } catch (_) {} };
const notify = (title: string, body: string) => { if (R.dnd) return; try { if (Notification.isSupported()) new Notification({ title, body }).show(); } catch (_) {} };
function loadSettings() {
  const o: any = db.loadSettings();
  // 解密敏感设置；旧版本留下的明文在加密可用时立即改存为密文
  ENC.available = cipher.available(); ENC.failed = [];
  const migrate: string[] = [];
  for (const k of secure.SENSITIVE_KEYS) {
    if (!(k in o)) continue;
    const r = secure.unseal(k, o[k], cipher);
    if (r.failed) { ENC.failed.push(k); delete o[k]; log(`敏感设置 ${k} 无法解密（数据库可能来自别的电脑或账户），已重置`); }
    else { o[k] = r.value; if (r.plain && ENC.available) migrate.push(k); }
  }
  S = { ...structuredClone(DEFAULTS), ...o, quota: { ...DEFAULTS.quota, ...(o.quota || {}) }, newProc: { ...DEFAULTS.newProc, ...(o.newProc || {}) }, remind: { ...DEFAULTS.remind, ...(o.remind || {}) }, memTrim: { ...DEFAULTS.memTrim, ...(o.memTrim || {}) }, vpn: { ...DEFAULTS.vpn, ...(o.vpn || {}) }, privacy: { ...DEFAULTS.privacy, ...(o.privacy || {}) }, anim: { ...DEFAULTS.anim, ...(o.anim || {}) } };
  if (SAFE) S.memTrim = { ...S.memTrim, auto: false };
  if (migrate.length) { save(...migrate); log('已把旧版明文敏感设置改为加密保存：' + migrate.join(',')); }
  if (ENC.failed.includes('lock')) setTimeout(() => notify('面板密码已失效', '数据库来自别的电脑或 Windows 账户，密码无法解密，已移除。请在 隐私 页重新设置。'), 3000);
  if (SAFE) S.privacy = { ...S.privacy, hw: false, conn: false, dns: false, proc: false, health: false, fullscreenHide: false, probe: false };
}

// 共享上下文：windows / scheduler / ipc 三个模块的唯一数据源
// （unlocked 只存这里，不再有模块级副本；maybeClearFlag 收 tickN 参数，因为采样计数在 scheduler 里）
const ctx: any = {
  S, R, SAFE, ENC, userDir, flagPath, safeFile, save, log,
  unlocked: false, quitting: false, petReady: false,
  startedAt, si, DEFAULTS, maybeClearFlag
};
function maybeClearFlag(n: number) {
  if (!startOk && ctx.petReady && n >= 2) { startOk = true; try { fs.unlinkSync(flagPath); } catch (_) {} log('启动完成'); }
}

let win: any = null, sched: any = null;

/* ---------- 生命周期 ---------- */
app.on('web-contents-created', (_e, c) => { c.on('will-navigate', (e) => e.preventDefault()); c.setWindowOpenHandler(() => ({ action: 'deny' })); });
app.whenReady().then(() => {
  if (!gotLock) return;
  session.defaultSession.setPermissionRequestHandler((_w, _p, cb) => cb(false));
  Menu.setApplicationMenu(null);
  log('应用就绪');
  const st = db.init(path.join(app.getPath('userData'), 'data'));
  log('数据库 ' + (st.ok ? '正常' : '不可用 ' + st.error) + (st.recovered ? '（已重建）' : ''));
  loadSettings();
  if (st.ok) { try { db.prune(S.retentionDays); } catch (_) {} }
  // 模块装配顺序：窗口 → 调度器 → IPC（调度器在创建时把 publish/doTrim/setRuntime/applyPatch 挂到 ctx 上）
  win = createWindowManager(ctx);
  sched = createScheduler(ctx, win);
  setupIpc(ctx, win, sched);
  vpn.init({
    log, getBackup: () => S.vpnProxyBackup || null, setBackup: (b) => { S.vpnProxyBackup = b; save('vpnProxyBackup'); },
    onChange: () => {
      win.refreshMenu(); const s = vpn.status(); win.sendDash('vpn', s);
      if (s.state === 'error' && s.error) notify('VPN 已断开', s.error);
      delete S.baselines.proxy; // 代理是 NetPet 自己改的，下次体检重新建立基线，不误报“代理被修改”
    }
  });
  vpn.recoverProxy().catch(() => {});
  win.createPet(); win.createTray(); sched.start();
  // 显示器变化（插拔/改分辨率/改缩放）时，把宠物拉回当前工作区；每 10 秒看门狗再检查一次。
  const onDisplayChanged = () => { log('显示器变化，检查宠物位置'); win.ensurePetVisible(); };
  screen.on('display-added', onDisplayChanged);
  screen.on('display-removed', onDisplayChanged);
  screen.on('display-metrics-changed', onDisplayChanged);
  powerMonitor.on('suspend', () => db.flush());
  powerMonitor.on('shutdown', () => { try { db.flush(); save('growth'); } catch (_) {} });
  powerMonitor.on('resume', () => { sched.onResume(); win.ensurePetVisible(); });
  if (!st.ok) dialog.showMessageBox({ type: 'warning', title: 'NetPet', message: '本地数据库不可用', detail: `设置和统计将无法保存。\n原因：${st.error}` });
  else if (st.recovered) dialog.showMessageBox({ type: 'warning', title: 'NetPet', message: '数据库文件已损坏，已自动重建', detail: '旧文件已保留（文件名含 .corrupt-），设置已恢复为默认值。' });
  if (!S.onboarded) win.openDashboard('pri');
  // 安全模式是“粘住”的：启动时明确告诉用户一次，避免功能被静默关闭
  else if (SAFE) { notify('NetPet 正在安全模式下运行', '3D、硬件监控等功能已暂时关闭。打开主面板顶部可一键退出安全模式。'); win.openDashboard(); }
  if (process.env.NETPET_TEST) (global as any).__np = { openDashboard: (...a: any[]) => win.openDashboard(...a), togglePanel: () => win.togglePanel(), applyPatch: (p: any) => sched.applyPatch(p), setRuntime: (p: any) => sched.setRuntime(p), resetPet: () => win.resetPet(), ensurePetVisible: () => win.ensurePetVisible(), wins: () => ({ pet: win.getPet(), dash: win.getDash(), panel: win.getPanel() }), S: () => S, M: sched.M, runHealth: () => sched.runHealth() };
});
app.on('second-instance', () => { if (win) win.openDashboard(); });
app.on('window-all-closed', () => { /* 有此监听即不会在窗口全关时退出，常驻托盘 */ });
let quitDone = false;
app.on('child-process-gone', (_e, d) => log(`子进程退出 type=${d.type} reason=${d.reason}`));
app.on('before-quit', (e) => {
  if (quitDone) return;
  e.preventDefault(); quitDone = true; ctx.quitting = true;
  if (sched) sched.stop();
  if (win) win.stopTimers();
  save('growth'); fullscreen.stop(); netmon.stop(); security.killAll(); // 不留下任何后台子进程
  // 先断开 VPN 并恢复系统代理，再停采集进程
  vpn.stop().catch(() => {}).finally(() => stopCollector().finally(() => { db.close(); log('正常退出'); app.quit(); }));
});
