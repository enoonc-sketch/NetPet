import { app, BrowserWindow, Tray, Menu, nativeImage, screen, Notification } from 'electron';
import path from 'node:path';
import * as vpn from './vpn';
import { clampPetBounds, defaultPetBounds, petSize } from './petgeom';
import { RateBudget } from './guards';
import { PETS } from '../shared/petlist';

export function createWindowManager(ctx: any) {
  let pet: BrowserWindow | null = null;
  let dash: BrowserWindow | null = null;
  let panel: BrowserWindow | null = null;
  let tray: Tray | null = null;
  let panelHiddenAt = 0;
  let petRecreateTimer: any = null;
  let petRecreateN = 0;
  let resetTimer: any = null;

  const recreateBudget = new RateBudget(3, 5 * 60e3);
  const recreateBudgetLeft = () => recreateBudget.left();
  const allDisplays = () => screen.getAllDisplays().map((d) => ({ workArea: d.workArea }));
  const webPrefs = () => ({
    preload: path.join(__dirname, 'preload.js'),
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
    webSecurity: true
  });

  const send = (w: BrowserWindow | null, ch: string, d?: unknown) => {
    if (w && !w.isDestroyed()) w.webContents.send(ch, d);
  };
  const sendAll = (ch: string, d?: unknown) => { send(pet, ch, d); send(dash, ch, d); send(panel, ch, d); };
  const notify = (title: string, body: string) => {
    if (ctx.R.dnd) return;
    try { if (Notification.isSupported()) new Notification({ title, body }).show(); } catch (_) {}
  };
  const isOurs = (e: any) => [pet, dash, panel].some((w) => w && !w.isDestroyed() && w.webContents === e.sender);

  function schedulePetRecreate(reason: string) {
    if (ctx.quitting || petRecreateTimer) return;
    if (!recreateBudgetLeft()) {
      ctx.log(`宠物渲染进程多次崩溃(${reason})，已停止自动重建，请用托盘菜单“一键复位小宠物”`);
      notify('小宠物渲染失败', '宠物窗口多次崩溃已停止自动重建，请右键托盘图标 → 一键复位小宠物。');
      return;
    }
    petRecreateTimer = setTimeout(() => {
      petRecreateTimer = null; petRecreateN++; recreateBudget.use();
      ctx.log(`重建宠物窗口(${reason})，第 ${petRecreateN} 次`);
      try { if (pet && !pet.isDestroyed()) pet.destroy(); } catch (_) {}
      pet = null; createPet(); syncVisibility();
    }, 1500);
  }

  function watch(name: string, w: BrowserWindow) {
    w.on('unresponsive', () => ctx.log(`${name}窗口无响应`));
    w.on('responsive', () => ctx.log(`${name}窗口恢复响应`));
    w.webContents.on('render-process-gone', (_e, d) => {
      ctx.log(`${name}渲染进程退出 reason=${d.reason} code=${d.exitCode}`);
      if (name === '主面板') ctx.unlocked = false;
      if (name === '宠物') schedulePetRecreate(String(d.reason || 'gone'));
    });
  }

  function createPet() {
    const size = petSize(ctx.S.compact);
    const b = clampPetBounds(ctx.S.bounds, size.w, size.h, allDisplays());
    ctx.S.bounds = b;
    pet = new BrowserWindow({
      width: size.w, height: size.h, x: b.x, y: b.y,
      frame: false, transparent: true, resizable: false, skipTaskbar: true,
      hasShadow: false, alwaysOnTop: ctx.S.alwaysOnTop, webPreferences: webPrefs()
    });
    if (ctx.S.alwaysOnTop) pet.setAlwaysOnTop(true, 'screen-saver');
    watch('宠物', pet);
    pet.on('closed', () => { if (!ctx.quitting && recreateBudgetLeft()) schedulePetRecreate('closed'); });
    if (ctx.R.passthrough) pet.setIgnoreMouseEvents(true, { forward: true });
    pet.loadFile(path.join(__dirname, 'pet.html'));
    pet.webContents.on('did-finish-load', () => {
      send(pet, 'settings', { pet: ctx.S.pet, compact: ctx.S.compact });
      ctx.publish && ctx.publish(true);
    });
  }

  function createPanel() {
    panel = new BrowserWindow({
      width: 280, height: 400, show: false, frame: false, transparent: true,
      resizable: false, skipTaskbar: true, alwaysOnTop: true, hasShadow: false, webPreferences: webPrefs()
    });
    watch('小面板', panel);
    panel.loadFile(path.join(__dirname, 'panel.html'));
    panel.on('blur', () => { if (panel && panel.isVisible()) { panel.hide(); panelHiddenAt = Date.now(); } });
  }

  function showPanel() {
    if (!pet || pet.isDestroyed()) return;
    if (!panel || panel.isDestroyed()) createPanel();
    const b = pet.getBounds(), wa = screen.getDisplayMatching(b).workArea, [w, h] = [280, 400];
    const x = Math.min(wa.x + wa.width - w, Math.max(wa.x, b.x + b.width / 2 - w / 2));
    const y = b.y - h - 6 >= wa.y ? b.y - h - 6 : Math.min(wa.y + wa.height - h, b.y + b.height + 6);
    panel!.setPosition(Math.round(x), Math.round(y)); panel!.show(); panel!.focus();
  }

  function togglePanel() {
    if (panel && !panel.isDestroyed() && panel.isVisible()) { panel.hide(); return; }
    if (Date.now() - panelHiddenAt < 300) return;
    showPanel();
  }

  function openDashboard(tab?: string) {
    if (panel && !panel.isDestroyed()) panel.hide();
    if (dash && !dash.isDestroyed()) { dash.show(); dash.focus(); if (tab) send(dash, 'goto', tab); return; }
    dash = new BrowserWindow({
      width: 1040, height: 720, minWidth: 840, minHeight: 580, title: 'NetPet',
      autoHideMenuBar: true, icon: path.join(__dirname, 'assets', 'icon.png'), webPreferences: webPrefs()
    });
    watch('主面板', dash);
    dash.loadFile(path.join(__dirname, 'dashboard.html'));
    if (tab) dash.webContents.once('did-finish-load', () => send(dash, 'goto', tab));
    dash.on('closed', () => { dash = null; ctx.unlocked = false; }); // 关闭主面板即重新上锁
  }

  function resizePet() {
    if (!pet) return;
    const { w, h } = petSize(ctx.S.compact), b = pet.getBounds();
    const nb = clampPetBounds({ x: b.x + b.width - w, y: b.y + b.height - h }, w, h, allDisplays());
    pet.setResizable(true); pet.setBounds(nb); pet.setResizable(false);
    ctx.S.bounds = pet.getBounds(); ctx.save('bounds');
  }

  function syncVisibility() {
    if (!pet) return;
    const show = !ctx.R.userHidden && (!ctx.R.fsHidden || Date.now() < ctx.R.resetShowUntil);
    show ? pet.show() : pet.hide();
    if (!show && panel && !panel.isDestroyed()) panel.hide();
    if (tray) tray.setToolTip(show ? 'NetPet' : 'NetPet（宠物已隐藏，单击托盘图标可恢复）');
  }

  function ensurePetVisible() {
    if (!pet || pet.isDestroyed() || ctx.quitting) return;
    if (ctx.R.userHidden || (ctx.R.fsHidden && Date.now() >= ctx.R.resetShowUntil)) return;
    const size = petSize(ctx.S.compact);
    const nb = clampPetBounds(pet.getBounds(), size.w, size.h, allDisplays());
    const b = pet.getBounds();
    if (nb.x !== b.x || nb.y !== b.y) {
      ctx.log(`宠物位置越界，已拉回 (${b.x},${b.y}) → (${nb.x},${nb.y})`);
      pet.setBounds(nb); ctx.S.bounds = nb; ctx.save('bounds');
    }
    if (!pet.isVisible()) { ctx.log('宠物本该显示却不可见，已重新显示'); pet.show(); pet.moveTop(); }
  }

  function resetPet() {
    if (!pet || pet.isDestroyed()) createPet();
    const size = petSize(ctx.S.compact);
    const b = defaultPetBounds(screen.getPrimaryDisplay().workArea, size.w, size.h);
    ctx.R.userHidden = false; ctx.R.passthrough = false; ctx.R.resetShowUntil = Date.now() + 30000;
    ctx.S.bounds = b; ctx.save('bounds');
    pet!.setIgnoreMouseEvents(false);
    pet!.setBounds(b);
    if (ctx.S.alwaysOnTop) pet!.setAlwaysOnTop(true, 'screen-saver');
    syncVisibility(); pet!.show(); pet!.moveTop(); refreshMenu();
    if (resetTimer) clearTimeout(resetTimer);
    resetTimer = setTimeout(() => { resetTimer = null; if (!ctx.quitting) syncVisibility(); }, 30100);
    ctx.log(`宠物已一键复位到 (${b.x},${b.y})${ctx.R.fsHidden ? '（全屏隐藏开启中，30 秒后如仍在全屏会再次隐藏）' : ''}`);
    return { ...b, fullscreenHidden: ctx.R.fsHidden };
  }

  function buildMenu() {
    return Menu.buildFromTemplate([
      { label: '一键复位小宠物', click: () => resetPet() },
      { label: '显示宠物', enabled: ctx.R.userHidden, click: () => { ctx.R.userHidden = false; syncVisibility(); refreshMenu(); } },
      { label: '隐藏宠物', enabled: !ctx.R.userHidden, click: () => { ctx.R.userHidden = true; syncVisibility(); refreshMenu(); } },
      { label: '打开主面板', click: () => openDashboard() },
      { label: '清理系统垃圾…', click: () => openDashboard('clean') },
      { label: '启动管理…', click: () => openDashboard('boot') },
      { label: '整理运行内存', click: () => { ctx.doTrim && ctx.doTrim(false).catch(() => {}); } },
      { label: '检查系统更新…', click: () => openDashboard('upd') },
      { label: vpn.running() ? 'VPN：已连接（点击断开）' : 'VPN（sing-box）…', click: () => { if (vpn.running()) vpn.stop(); else openDashboard('vpn'); } },
      { type: 'separator' },
      { label: '暂停监控', type: 'checkbox', checked: ctx.R.paused, click: (i) => ctx.setRuntime({ paused: i.checked }) },
      { label: '勿扰模式', type: 'checkbox', checked: ctx.R.dnd, click: (i) => ctx.setRuntime({ dnd: i.checked }) },
      { label: '鼠标穿透（宠物不可点击）', type: 'checkbox', checked: ctx.R.passthrough, click: (i) => ctx.setRuntime({ passthrough: i.checked }) },
      { label: '紧凑模式（更小的宠物窗口）', type: 'checkbox', checked: ctx.S.compact, click: (i) => ctx.applyPatch({ compact: i.checked }) },
      { label: '切换宠物', submenu: PETS.map((p) => ({ label: `${p.emoji} ${p.name}`, type: 'radio', checked: ctx.S.pet === p.id, click: () => ctx.applyPatch({ pet: p.id }) })) },
      { type: 'separator' },
      { label: '设置', click: () => openDashboard('set') },
      { label: '检查 NetPet 新版本…', click: () => openDashboard('set') },
      { label: '开机自启', type: 'checkbox', checked: app.getLoginItemSettings().openAtLogin, click: (i) => ctx.applyPatch({ autostart: i.checked }) },
      { label: '退出软件', click: () => app.quit() }
    ]);
  }

  const refreshMenu = () => { if (tray) tray.setContextMenu(buildMenu()); };

  function createTray() {
    try {
      tray = new Tray(nativeImage.createFromPath(path.join(__dirname, 'assets', 'icon.png')).resize({ width: 32, height: 32 }));
      tray.setToolTip('NetPet'); refreshMenu();
      tray.on('click', () => {
        if (ctx.R.userHidden) { ctx.R.userHidden = false; syncVisibility(); refreshMenu(); }
        else tray!.popUpContextMenu(buildMenu());
      });
      tray.on('double-click', () => openDashboard());
    } catch (_) { tray = null; }
  }

  function stopTimers() {
    clearTimeout(petRecreateTimer);
    clearTimeout(resetTimer);
  }

  return {
    createPet, createPanel, showPanel, togglePanel, openDashboard, resizePet,
    syncVisibility, ensurePetVisible, resetPet, buildMenu, refreshMenu, createTray,
    send, sendAll, sendDash: (ch: string, d?: unknown) => send(dash, ch, d),
    sendPanel: (ch: string, d?: unknown) => send(panel, ch, d),
    setTrayTip: (t: string) => { if (tray) tray.setToolTip(t); },
    notify, isOurs, allDisplays, stopTimers,
    getPet: () => pet, getDash: () => dash, getPanel: () => panel
  };
}
