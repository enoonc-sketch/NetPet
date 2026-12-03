import { app, BrowserWindow, Tray, Menu, nativeImage, screen, Notification } from 'electron';
import path from 'node:path';
import * as vpn from './vpn';
import { clampPetBounds, defaultPetBounds, petSize } from './petgeom';
import { RateBudget } from './guards';
import { PETS } from '../shared/petlist';
import { t } from '../shared/i18n';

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
      notify(t('n.petFail.t'), t('n.petFail.b'));
      return;
    }
    petRecreateTimer = setTimeout(() => {
      petRecreateTimer = null;
      petRecreateN++;
      recreateBudget.use();
      ctx.log(`重建宠物窗口(${reason})，第 ${petRecreateN} 次`);
      try { if (pet && !pet.isDestroyed()) pet.destroy(); } catch (_) {}
      pet = null;
      createPet();
      syncVisibility();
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
      send(pet, 'settings', { pet: ctx.S.pet, compact: ctx.S.compact, look: ctx.S.look, lang: ctx.lang });
      ctx.publish && ctx.publish(true);
    });
  }

  function createPanel() {
    panel = new BrowserWindow({
      width: 296, height: 448, show: false, frame: false, transparent: true,
      resizable: false, skipTaskbar: true, alwaysOnTop: true, hasShadow: false, webPreferences: webPrefs()
    });
    watch('小面板', panel);
    panel.loadFile(path.join(__dirname, 'panel.html'));
    panel.webContents.on('did-finish-load', () => {
      send(panel, 'settings', { lang: ctx.lang });
      if (ctx.focusView) send(panel, 'focus', ctx.focusView());
    });
    panel.on('blur', () => { if (panel && panel.isVisible()) { panel.hide(); panelHiddenAt = Date.now(); } });
  }

  function showPanel() {
    if (!pet || pet.isDestroyed()) return;
    if (!panel || panel.isDestroyed()) createPanel();
    const b = pet.getBounds(), wa = screen.getDisplayMatching(b).workArea, [w, h] = [296, 448];
    const x = Math.min(wa.x + wa.width - w, Math.max(wa.x, b.x + b.width / 2 - w / 2));
    const y = b.y - h - 6 >= wa.y ? b.y - h - 6 : Math.min(wa.y + wa.height - h, b.y + b.height + 6);
    panel!.setPosition(Math.round(x), Math.round(y));
    panel!.show();
    panel!.focus();
  }

  function togglePanel() {
    if (panel && !panel.isDestroyed() && panel.isVisible()) { panel.hide(); return; }
    if (Date.now() - panelHiddenAt < 300) return;
    showPanel();
  }

  function openDashboard(tab?: string) {
    if (panel && !panel.isDestroyed()) panel.hide();
    if (dash && !dash.isDestroyed()) {
      dash.show();
      dash.focus();
      if (tab) send(dash, 'goto', tab);
      return;
    }
    dash = new BrowserWindow({
      width: 1200, height: 780, minWidth: 920, minHeight: 620, title: 'NetPet',
      autoHideMenuBar: true, icon: path.join(__dirname, 'assets', 'icon.png'), webPreferences: webPrefs()
    });
    watch('主面板', dash);
    dash.loadFile(path.join(__dirname, 'dashboard.html'));
    if (tab) dash.webContents.once('did-finish-load', () => send(dash, 'goto', tab));
    dash.on('closed', () => { dash = null; ctx.unlocked = false; });
  }

  function resizePet() {
    if (!pet) return;
    const { w, h } = petSize(ctx.S.compact), b = pet.getBounds();
    const nb = clampPetBounds({ x: b.x + b.width - w, y: b.y + b.height - h }, w, h, allDisplays());
    pet.setResizable(true);
    pet.setBounds(nb);
    pet.setResizable(false);
    ctx.S.bounds = pet.getBounds();
    ctx.save('bounds');
  }

  function syncVisibility() {
    if (!pet) return;
    const show = !ctx.R.userHidden && (!ctx.R.fsHidden || Date.now() < ctx.R.resetShowUntil);
    show ? pet.show() : pet.hide();
    if (!show && panel && !panel.isDestroyed()) panel.hide();
    if (tray) tray.setToolTip(show ? 'NetPet' : t('tray.hiddenTip'));
  }

  function togglePetVisibility() {
    if (!pet || pet.isDestroyed()) { resetPet(); return; }
    if (ctx.R.userHidden) {
      ctx.R.userHidden = false;
      if (ctx.R.fsHidden) {
        ctx.R.resetShowUntil = Date.now() + 30000;
        if (resetTimer) clearTimeout(resetTimer);
        resetTimer = setTimeout(() => { resetTimer = null; if (!ctx.quitting) syncVisibility(); }, 30100);
      }
      syncVisibility();
      pet.moveTop();
    } else if (ctx.R.fsHidden && Date.now() >= ctx.R.resetShowUntil) {
      ctx.R.resetShowUntil = Date.now() + 30000;
      if (resetTimer) clearTimeout(resetTimer);
      resetTimer = setTimeout(() => { resetTimer = null; if (!ctx.quitting) syncVisibility(); }, 30100);
      syncVisibility();
      pet.moveTop();
    } else {
      ctx.R.userHidden = true;
      syncVisibility();
    }
    refreshMenu();
  }

  function ensurePetVisible() {
    if (!pet || pet.isDestroyed() || ctx.quitting) return;
    if (ctx.R.userHidden || (ctx.R.fsHidden && Date.now() >= ctx.R.resetShowUntil)) return;
    const size = petSize(ctx.S.compact);
    const nb = clampPetBounds(pet.getBounds(), size.w, size.h, allDisplays());
    const b = pet.getBounds();
    if (nb.x !== b.x || nb.y !== b.y) {
      ctx.log(`宠物位置越界，已拉回 (${b.x},${b.y}) → (${nb.x},${nb.y})`);
      pet.setBounds(nb);
      ctx.S.bounds = nb;
      ctx.save('bounds');
    }
    if (!pet.isVisible()) {
      ctx.log('宠物本该显示却不可见，已重新显示');
      pet.show();
      pet.moveTop();
    }
  }

  function resetPet() {
    if (!pet || pet.isDestroyed()) createPet();
    const size = petSize(ctx.S.compact);
    const b = defaultPetBounds(screen.getPrimaryDisplay().workArea, size.w, size.h);
    ctx.R.userHidden = false;
    ctx.R.passthrough = false;
    ctx.R.resetShowUntil = Date.now() + 30000;
    ctx.S.bounds = b;
    ctx.save('bounds');
    pet!.setIgnoreMouseEvents(false);
    pet!.setBounds(b);
    if (ctx.S.alwaysOnTop) pet!.setAlwaysOnTop(true, 'screen-saver');
    syncVisibility();
    pet!.show();
    pet!.moveTop();
    refreshMenu();
    if (resetTimer) clearTimeout(resetTimer);
    resetTimer = setTimeout(() => { resetTimer = null; if (!ctx.quitting) syncVisibility(); }, 30100);
    ctx.log(`宠物已一键复位到 (${b.x},${b.y})${ctx.R.fsHidden ? '（全屏隐藏开启中，30 秒后如仍在全屏会再次隐藏）' : ''}`);
    return { ...b, fullscreenHidden: ctx.R.fsHidden };
  }

  function buildMenu() {
    const hkSuffix = ctx.S.hotkey && ctx.hotkeyOk ? ` (${ctx.S.hotkey})` : '';
    const fc = ctx.focusView ? ctx.focusView() : null;
    const focusLabel = fc && fc.phase !== 'idle'
      ? t('tray.focus.state', {
        phase: fc.phase === 'focus' ? t('focus.phase.focus') : t('focus.phase.break'),
        min: Math.max(1, Math.ceil((fc.running && fc.endsAt ? Math.max(0, fc.endsAt - Date.now()) : fc.remainMs) / 60000)),
        paused: fc.running ? '' : t('tray.focus.paused')
      })
      : t('tray.focus.idle');

    return Menu.buildFromTemplate([
      { label: t('tray.reset'), click: () => resetPet() },
      { label: t('tray.show') + (ctx.R.userHidden ? hkSuffix : ''), enabled: ctx.R.userHidden, click: () => { ctx.R.userHidden = false; syncVisibility(); refreshMenu(); } },
      { label: t('tray.hide') + (!ctx.R.userHidden ? hkSuffix : ''), enabled: !ctx.R.userHidden, click: () => { ctx.R.userHidden = true; syncVisibility(); refreshMenu(); } },
      { label: t('tray.open'), click: () => openDashboard() },
      { type: 'separator' },
      {
        label: focusLabel,
        submenu: [
          { label: fc && fc.running ? t('focus.pause') : (fc && fc.phase !== 'idle' ? t('focus.resume') : t('pn.start')), click: () => ctx.focusCtl && ctx.focusCtl(fc && fc.running ? 'pause' : 'start') },
          { label: t('focus.reset'), enabled: !!(fc && fc.phase !== 'idle'), click: () => ctx.focusCtl && ctx.focusCtl('reset') },
          { type: 'separator' },
          { label: t('tray.focus.page'), click: () => openDashboard('focus') }
        ]
      },
      { label: t('tray.pm'), click: () => openDashboard('pm') },
      { label: t('tray.trim'), click: () => { ctx.doTrim && ctx.doTrim(false, 'manual').catch(() => {}); } },
      { label: t('tray.clean'), click: () => openDashboard('clean') },
      { label: t('tray.disk'), click: () => openDashboard('disk') },
      { label: t('tray.boot'), click: () => openDashboard('boot') },
      { label: t('tray.drv'), click: () => openDashboard('drv') },
      { label: t('tray.av'), click: () => openDashboard('av') },
      { label: t('tray.power.page'), click: () => openDashboard('power') },
      { label: t('tray.upd'), click: () => openDashboard('upd') },
      { label: vpn.running() ? t('tray.vpnOn') : t('tray.vpn'), click: () => { if (vpn.running()) vpn.stop(); else openDashboard('vpn'); } },
      { type: 'separator' },
      { label: t('tray.pause'), type: 'checkbox', checked: ctx.R.paused, click: (i) => ctx.setRuntime({ paused: i.checked }) },
      { label: t('tray.dnd'), type: 'checkbox', checked: ctx.R.dnd, click: (i) => ctx.setRuntime({ dnd: i.checked }) },
      { label: t('tray.pass'), type: 'checkbox', checked: ctx.R.passthrough, click: (i) => ctx.setRuntime({ passthrough: i.checked }) },
      { label: t('tray.compact'), type: 'checkbox', checked: ctx.S.compact, click: (i) => ctx.applyPatch({ compact: i.checked }) },
      {
        label: t('tray.pets'),
        submenu: PETS.map((p) => ({
          label: `${p.emoji} ${t('pet.' + p.id)}`,
          type: 'radio',
          checked: ctx.S.pet === p.id,
          click: () => ctx.applyPatch({ pet: p.id })
        }))
      },
      {
        label: t('tray.lang'),
        submenu: [
          { label: t('lang.auto'), type: 'radio', checked: ctx.S.language === 'auto', click: () => ctx.applyPatch({ language: 'auto' }) },
          { label: '中文', type: 'radio', checked: ctx.S.language === 'zh', click: () => ctx.applyPatch({ language: 'zh' }) },
          { label: 'English', type: 'radio', checked: ctx.S.language === 'en', click: () => ctx.applyPatch({ language: 'en' }) }
        ]
      },
      { type: 'separator' },
      { label: t('tray.settings'), click: () => openDashboard('set') },
      { label: t('tray.selfupd'), click: () => openDashboard('set') },
      { label: t('tray.autostart'), type: 'checkbox', checked: app.getLoginItemSettings().openAtLogin, click: (i) => ctx.applyPatch({ autostart: i.checked }) },
      { label: t('tray.quit'), click: () => app.quit() }
    ]);
  }

  const refreshMenu = () => { if (tray) tray.setContextMenu(buildMenu()); };

  function createTray() {
    try {
      tray = new Tray(nativeImage.createFromPath(path.join(__dirname, 'assets', 'icon.png')).resize({ width: 32, height: 32 }));
      tray.setToolTip('NetPet');
      refreshMenu();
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
    syncVisibility, togglePetVisibility, ensurePetVisible, resetPet, buildMenu, refreshMenu, createTray,
    send, sendAll, sendDash: (ch: string, d?: unknown) => send(dash, ch, d),
    sendPanel: (ch: string, d?: unknown) => send(panel, ch, d),
    setTrayTip: (tip: string) => { if (tray) tray.setToolTip(tip); },
    notify, isOurs, allDisplays, stopTimers,
    getPet: () => pet, getDash: () => dash, getPanel: () => panel
  };
}
