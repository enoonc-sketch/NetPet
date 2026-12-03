import { app, ipcMain, dialog, shell, screen } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { execFile } from 'node:child_process';
import * as db from './db';
import * as secure from './secure';
import * as security from './security';
import * as cleaner from './cleaner';
import * as startup from './startup';
import * as vpn from './vpn';
import * as winupdate from './winupdate';
import * as selfupdate from './selfupdate';
import * as settingsio from './settingsio';
import * as drivers from './drivers';
import * as diskopt from './diskopt';
import * as powerMod from './power';
import * as defender from './defender';
import * as procmgr from './procmgr';
import * as memtrim from './memtrim';
import { petSize, clampPetBounds } from './petgeom';
import { VIRT } from './scheduler';
import { fillDays, summarize } from '../shared/report';
import { bucketize, rangeSpec } from '../shared/series';
import { parseSi, protectedReason, validPid, validPriority, worthChecking } from '../shared/procview';
import { t } from '../shared/i18n';

const clamp = (v: any, a: number, b: number, d: number) => { v = Number(v); return Number.isFinite(v) ? Math.min(b, Math.max(a, Math.round(v))) : d; };
const str = (v: any, n = 100) => (typeof v === 'string' ? v.slice(0, n) : '');

export function setupIpc(ctx: any, win: any, sched: any) {
  let dragO: number[] | null = null;
  let unlockFails = 0;
  let unlockLockedUntil = 0;
  let lastProcList: any[] = [];
  let lastDiskReport: diskopt.DiskReport | null = null;

  const getSelfPids = () => [process.pid, ...app.getAppMetrics().map((m) => m.pid)];

  const on = (ch: string, fn: (a?: any, e?: any) => any) =>
    ipcMain.on(ch, (e: any, a: any) => { if (win.isOurs(e)) fn(a, e); });

  const handlePublic = (ch: string, fn: (a?: any, e?: any) => any) =>
    ipcMain.handle(ch, (e: any, a: any) => {
      if (!win.isOurs(e)) throw new Error('untrusted sender');
      return fn(a, e);
    });

  /** 敏感通道统一鉴权包装器：只读 ctx.unlocked，未解锁一律拒绝 */
  const handleProtected = (ch: string, fn: (a?: any, e?: any) => any) =>
    ipcMain.handle(ch, (e: any, a: any) => {
      if (!win.isOurs(e)) throw new Error('untrusted sender');
      if (ctx.S.lock && !ctx.unlocked) {
        ctx.log(`拒绝未解锁访问敏感通道：${ch}`);
        throw new Error('locked');
      }
      return fn(a, e);
    });

  /* ---------- 宠物窗口交互事件 ---------- */
  on('drag-start', () => { const pet = win.getPet(); if (pet && !pet.isDestroyed()) dragO = pet.getPosition(); });
  on('drag-move', (d) => {
    const pet = win.getPet();
    if (!pet || pet.isDestroyed() || !dragO || !d) return;
    const size = petSize(ctx.S.compact);
    const nb = clampPetBounds({ x: dragO[0] + clamp(d.dx, -5000, 5000, 0), y: dragO[1] + clamp(d.dy, -5000, 5000, 0) }, size.w, size.h, win.allDisplays());
    pet.setPosition(nb.x, nb.y);
  });
  on('drag-end', () => {
    dragO = null;
    const pet = win.getPet();
    if (pet && !pet.isDestroyed()) {
      const size = petSize(ctx.S.compact);
      ctx.S.bounds = clampPetBounds(pet.getBounds(), size.w, size.h, win.allDisplays());
      pet.setBounds(ctx.S.bounds);
      ctx.save('bounds');
    }
  });
  on('pet-click', win.togglePanel);
  on('pet-dblclick', () => win.openDashboard());
  on('pet-menu', () => { const pet = win.getPet(); if (pet && !pet.isDestroyed()) win.buildMenu().popup({ window: pet }); });
  on('panel-open-main', () => win.openDashboard());
  on('pet-ready', () => { ctx.petReady = true; ctx.maybeClearFlag(sched.getTickN()); });

  const cache: any = { disks: [0, []], gpu: [0, []], ifs: [0, []], bat: [0, null], procs: [0, null], titles: [0, {}] };
  const cached = async (k: string, ms: number, fn: () => Promise<any>) => {
    if (Date.now() - cache[k][0] > ms) {
      try { cache[k] = [Date.now(), await fn()]; } catch (_) { cache[k] = [Date.now(), k === 'bat' ? null : k === 'titles' ? {} : []]; }
    }
    return cache[k][1];
  };

  /* ---------- 公开通道（解锁前允许） ---------- */
  handlePublic('get-lang', () => ctx.lang || 'zh');
  handlePublic('lock-status', () => !!ctx.S.lock && !ctx.unlocked);
  handlePublic('unlock', (pw) => {
    if (!ctx.S.lock) { ctx.unlocked = true; return true; }
    const now = Date.now();
    if (now < unlockLockedUntil) throw new Error('too-many-attempts');
    const ok = secure.verifyPassword(str(pw, 64), ctx.S.lock);
    if (ok) {
      unlockFails = 0;
      unlockLockedUntil = 0;
      ctx.unlocked = true;
      return true;
    }
    unlockFails++;
    if (unlockFails >= 5) {
      unlockFails = 0;
      unlockLockedUntil = now + 60e3;
      ctx.log('面板密码连续输错 5 次，锁定 60 秒');
      throw new Error('too-many-attempts');
    }
    return false;
  });

  handlePublic('get-settings', () => ({
    privacy: ctx.S.privacy,
    memTrim: ctx.S.memTrim,
    quota: ctx.S.quota,
    remind: ctx.S.remind,
    newProc: { on: ctx.S.newProc.on, learnUntil: ctx.S.newProc.learnUntil, count: ctx.S.newProc.known.length },
    compact: ctx.S.compact,
    alwaysOnTop: ctx.S.alwaysOnTop,
    retentionDays: ctx.S.retentionDays,
    pet: ctx.S.pet,
    memAlert: ctx.S.memAlert,
    anim: ctx.S.anim,
    autostart: app.getLoginItemSettings().openAtLogin,
    safe: ctx.SAFE,
    hasLock: !!ctx.S.lock,
    packaged: app.isPackaged,
    onboarded: ctx.S.onboarded,
    welcomed: !!ctx.S.welcomed,
    version: app.getVersion(),
    dataDir: app.getPath('userData'),
    hotkey: ctx.S.hotkey,
    hotkeyOk: ctx.hotkeyOk,
    procHotkey: ctx.S.procHotkey,
    procHotkeyOk: ctx.procHotkeyOk,
    language: ctx.S.language,
    lang: ctx.lang,
    speedAlert: ctx.S.speedAlert,
    look: ctx.S.look,
    focus: ctx.S.focus,
    weekly: ctx.S.weekly,
    diskAuto: ctx.S.diskAuto,
    defSched: ctx.S.defSched,
    power: ctx.S.power,
    powerBackup: ctx.S.powerBackup ? { at: ctx.S.powerBackup.at } : null,
    powerAuto: ctx.powerAuto
  }));

  handlePublic('ack-privacy', () => { ctx.S.onboarded = true; ctx.save('onboarded'); return true; });
  handlePublic('get-pstate', () => sched.getLastP());
  handlePublic('get-runtime', () => ({ ...ctx.R, state: sched.M.state }));
  handlePublic('focus-get', () => sched.focusView());
  handlePublic('focus-ctl', (a) => sched.focusCtl(str(a && a.action, 20)));

  handlePublic('get-pet-status', () => {
    const pet = win.getPet();
    return {
      userHidden: ctx.R.userHidden, fsHidden: ctx.R.fsHidden,
      fullscreenHide: !!ctx.S.privacy.fullscreenHide,
      bounds: ctx.S.bounds,
      visible: !!(pet && !pet.isDestroyed() && pet.isVisible())
    };
  });

  handlePublic('get-system', async () => {
    const out: any = {
      today: ctx.S.privacy.net ? db.today() : null,
      month: ctx.S.privacy.net ? db.month() : null,
      netOn: ctx.S.privacy.net,
      hwOn: ctx.S.privacy.hw,
      uptime: os.uptime(),
      quotaGB: ctx.S.quota.gb
    };
    if (!ctx.S.privacy.hw) return out;
    out.disks = (await cached('disks', 10000, () => ctx.si.fsSize())).filter((d: any) => d.size > 0).map((d: any) => ({ mount: d.mount, size: d.size, used: d.used, pct: d.use }));
    out.gpu = await cached('gpu', 15000, async () => (await ctx.si.graphics()).controllers.map((c: any) => ({ name: c.model, util: c.utilizationGpu ?? null, memUsed: c.memoryUsed ?? null, memTotal: c.memoryTotal ?? c.vram ?? null })));
    out.temp = sched.M.temp;
    out.battery = await cached('bat', 30000, async () => { const b = await ctx.si.battery(); return b && b.hasBattery ? { pct: b.percent, charging: b.isCharging } : null; }) || null;
    try { out.summary = db.hardwareSummary(24); } catch (_) {}
    return out;
  });

  /* ---------- 受保护敏感通道（统一鉴权） ---------- */
  handleProtected('set-password', (pw) => {
    pw = str(pw, 64);
    ctx.S.lock = pw ? secure.hashPassword(pw) : null;
    ctx.save('lock');
    ctx.unlocked = true;
    return !!ctx.S.lock;
  });
  handleProtected('set-settings', (p) => { sched.applyPatch(p); return true; });
  handleProtected('set-runtime', (p) => { sched.setRuntime(p && typeof p === 'object' ? p : {}); return true; });
  handleProtected('reset-pet', () => win.resetPet());
  handleProtected('exit-safe', () => {
    try { fs.unlinkSync(ctx.flagPath); } catch (_) {}
    try { fs.unlinkSync(ctx.safeFile); } catch (_) {}
    app.relaunch({ args: process.argv.slice(1).filter((a) => a !== '--safe') });
    app.quit();
    return true;
  });

  /* ---------- 设置导入 / 导出（v1.4+） ---------- */
  handleProtected('export-settings', async () => {
    const stamp = new Date().toISOString().slice(0, 10);
    const r = await dialog.showSaveDialog(win.getDash(), {
      defaultPath: `netpet-settings-${stamp}.json`,
      filters: [{ name: 'JSON', extensions: ['json'] }]
    });
    if (r.canceled || !r.filePath) return { ok: false };
    const payload = settingsio.buildExport(ctx.S, app.getVersion());
    fs.writeFileSync(r.filePath, JSON.stringify(payload, null, 2), 'utf8');
    return { ok: true, path: r.filePath };
  });

  handleProtected('import-settings', async (a) => {
    if (a && a.apply && a.patch) {
      sched.applyPatch(a.patch);
      return { ok: true, applied: true };
    }
    const r = await dialog.showOpenDialog(win.getDash(), {
      title: t('dlg.pickSettings'),
      properties: ['openFile'],
      filters: [{ name: 'JSON', extensions: ['json'] }]
    });
    if (r.canceled || !r.filePaths[0]) return { ok: false, canceled: true };
    const f = r.filePaths[0];
    const stat = fs.statSync(f);
    if (stat.size > settingsio.MAX_IMPORT_BYTES) return { ok: false, error: t('imp.big') };
    const parsed = settingsio.parseImport(fs.readFileSync(f, 'utf8'));
    if (!parsed.ok || !parsed.patch) return { ok: false, error: parsed.error || t('imp.read') };
    const newly = settingsio.newlyEnabledPrivacy(ctx.S.privacy, parsed.patch);
    if (newly.length) return { ok: true, needConfirm: true, newly, patch: parsed.patch, keys: parsed.keys };
    sched.applyPatch(parsed.patch);
    return { ok: true, applied: true, keys: parsed.keys };
  });

  /* ---------- 流量报表 / 硬件历史 / 番茄钟 / 每周小结 ---------- */
  handleProtected('get-traffic-report', (a) => {
    if (!ctx.S.privacy.net) return { disabled: true };
    const days = a && a.days === 30 ? 30 : 7;
    const rows = fillDays(db.daily(days), days);
    return summarize(rows);
  });

  handleProtected('get-hw-history', (a) => {
    if (!ctx.S.privacy.hw) return { disabled: true };
    const spec = rangeSpec(a && a.range === '7d' ? '7d' : '24h');
    const since = Date.now() - spec.ms;
    const raw = db.hardwareRows(since);
    const points = bucketize(raw, spec.bucket);
    return { points, since, bucket: spec.bucket, retentionDays: ctx.S.retentionDays };
  });

  handleProtected('focus-history', () => ({
    n: db.counterDays('focus_n', 14),
    min: db.counterDays('focus_min', 14)
  }));

  handleProtected('weekly-list', () => ({ list: db.weeklyList(12) }));
  handleProtected('weekly-regen', () => ({ summary: sched.generateWeekly(true) }));

  /* ---------- 运行内存整理与状态 ---------- */
  handleProtected('trim-mem', async () => sched.doTrim(false, 'manual'));
  handleProtected('last-trim', () => ctx.S.lastTrim || null);
  handleProtected('mem-status', async () => {
    if (!ctx.S.privacy.hw) return { disabled: true };
    const st = await memtrim.memStatus();
    let top: any = null;
    if (ctx.S.privacy.proc) {
      const l = (await cached('procs', 10000, async () => (await ctx.si.processes()).list))
        .filter((x: any) => x.name)
        .map((x: any) => ({ pid: x.pid, name: x.name, ws: (x.memRss || 0) * 1024, priv: (x.memVsz || 0) * 1024 }))
        .sort((a: any, b: any) => b.ws - a.ws)
        .slice(0, 12);
      top = l;
    }
    return { ...st, top };
  });
  handleProtected('mem-runs', () => {
    const runs = db.trimRuns(20);
    return { runs, tip: memtrim.ineffectiveTip(runs) };
  });

  /* ---------- 自更新与诊断包 ---------- */
  handleProtected('check-self-update', async () => {
    const r = await selfupdate.check(app.getVersion());
    ctx.S.lastSelfUpd = r;
    ctx.save('lastSelfUpd');
    ctx.log(`检查新版本：${r.ok ? (r.newer ? '有新版本 ' + r.latest : '已是最新') : r.error}`);
    return r;
  });
  handleProtected('last-self-update', () => ctx.S.lastSelfUpd || null);
  handleProtected('open-release', () => { shell.openExternal(selfupdate.safeReleaseUrl(ctx.S.lastSelfUpd && ctx.S.lastSelfUpd.url)); return true; });

  handleProtected('export-diag', async () => {
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    const r = await dialog.showSaveDialog(win.getDash(), { defaultPath: `netpet-diag-${stamp}.zip`, filters: [{ name: 'ZIP', extensions: ['zip'] }] });
    if (r.canceled || !r.filePath) return { ok: false };
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'netpet-diag-'));
    try {
      const info = {
        version: app.getVersion(), electron: process.versions.electron, os: `${os.type()} ${os.release()} ${os.arch()}`, cpus: os.cpus().length, memGB: +(os.totalmem() / 1073741824).toFixed(1),
        uptimeH: Math.round(os.uptime() / 3600), safe: ctx.SAFE, packaged: app.isPackaged, locale: app.getLocale(), lang: ctx.lang,
        displays: screen.getAllDisplays().map((d) => ({ bounds: d.bounds, scale: d.scaleFactor })), gpu: app.getGPUFeatureStatus(),
        db: { ...db.status(), path: undefined }, encAvailable: ctx.ENC.available, encFailed: ctx.ENC.failed,
        settings: { privacy: ctx.S.privacy, compact: ctx.S.compact, alwaysOnTop: ctx.S.alwaysOnTop, retentionDays: ctx.S.retentionDays, memAlert: ctx.S.memAlert, memTrim: ctx.S.memTrim, quotaGB: ctx.S.quota.gb, remind: ctx.S.remind, newProcOn: ctx.S.newProc.on, hasLock: !!ctx.S.lock, vpnConfigured: !!(ctx.S.vpn.exe && ctx.S.vpn.config), pet: ctx.S.pet, language: ctx.S.language, hotkey: ctx.S.hotkey, procHotkey: ctx.S.procHotkey },
        runtime: { ...ctx.R }, vpn: { state: vpn.status().state, error: secure.sanitizeLog(vpn.status().error), tun: vpn.status().tun },
        lastHealth: (() => { try { const h = db.lastHealth(); return h ? h.items.map((i) => ({ id: i.id, status: i.status, detail: i.detail })) : null; } catch (_) { return null; } })(),
        lastTrim: ctx.S.lastTrim, lastUpdate: ctx.S.lastUpdateCheck ? { at: ctx.S.lastUpdateCheck.at, ok: ctx.S.lastUpdateCheck.ok, error: ctx.S.lastUpdateCheck.error, count: ctx.S.lastUpdateCheck.items?.length, pendingReboot: ctx.S.lastUpdateCheck.pendingReboot } : null
      };
      fs.writeFileSync(path.join(tmp, 'info.json'), JSON.stringify(info, null, 2));
      const ld = path.join(ctx.userDir, 'logs');
      for (const f of fs.existsSync(ld) ? fs.readdirSync(ld) : []) { try { fs.copyFileSync(path.join(ld, f), path.join(tmp, f)); } catch (_) {} }
      fs.writeFileSync(path.join(tmp, 'README.txt'), '这是 NetPet 诊断包：info.json（版本、系统、开关状态）+ 日志。\r\n不包含：流量统计、连接记录、密码、VPN 程序/配置路径和内容。发送前可以自己打开检查。\r\n');
      ctx.log('导出诊断包 → ' + secure.sanitizeLog(r.filePath));
      if (process.platform !== 'win32') { const dst = r.filePath.replace(/\.zip$/i, ''); fs.cpSync(tmp, dst, { recursive: true }); return { ok: true, path: dst }; }
      const src = Buffer.from(path.join(tmp, '*'), 'utf8').toString('base64'), dst = Buffer.from(r.filePath, 'utf8').toString('base64');
      const ok = await new Promise<boolean>((res) => execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command',
        `$s=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${src}'));$d=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${dst}'));try{Compress-Archive -Path $s -DestinationPath $d -Force -ErrorAction Stop;'done'}catch{'fail'}`],
        { windowsHide: true, timeout: 60000, encoding: 'utf8' }, (e, o) => res(!e && String(o).trim() === 'done')));
      return ok ? { ok: true, path: r.filePath } : { ok: false, msg: t('err.zip') };
    } finally { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) {} }
  });

  /* ---------- 进程与任务管理器（v1.5+） ---------- */
  handleProtected('get-processes', async () => {
    if (!ctx.S.privacy.proc) return { disabled: true };
    const l = (await cached('procs', 10000, async () => (await ctx.si.processes()).list)).filter((x: any) => x.name).map((x: any) => ({ pid: x.pid, name: x.name, mem: x.memRss * 1024, cpu: x.cpu }));
    return { byMem: [...l].sort((a, b) => b.mem - a.mem).slice(0, 8), byCpu: [...l].sort((a, b) => b.cpu - a.cpu).slice(0, 8) };
  });

  handleProtected('pm-list', async () => {
    const [raw, titles] = await Promise.all([
      ctx.si.processes().then((r: any) => r.list || []),
      cached('titles', 4000, () => procmgr.windowTitles())
    ]);
    const selfPids = getSelfPids();
    const list = parseSi(raw, titles).map((p: any) => ({ ...p, prot: protectedReason(p.name, p.pid, selfPids) }));
    lastProcList = list;
    return { list, cores: os.cpus().length };
  });

  handleProtected('pm-detail', async (a) => {
    const pid = Number(a && a.pid);
    if (!validPid(pid)) return null;
    const p = lastProcList.find((x) => x.pid === pid);
    const parent = p ? lastProcList.find((x) => x.pid === p.ppid) : null;
    const sig = p && p.path ? await procmgr.signature(p.path) : { status: 'NotSigned', signer: '' };
    return { parentName: parent ? parent.name : '', sig, worth: worthChecking(p ? p.path : '', sig.status) };
  });

  handleProtected('pm-kill', async (a) => {
    const pid = Number(a && a.pid);
    if (!validPid(pid)) return { ok: false, code: 'badPid' };
    const p = lastProcList.find((x) => x.pid === pid);
    const prot = protectedReason(p ? p.name : '', pid, getSelfPids());
    if (prot) return { ok: false, code: 'protected', reason: prot };
    const r = await procmgr.kill(pid, { force: !!(a && a.force), tree: !!(a && a.tree) });
    ctx.log(`结束进程 PID=${pid} tree=${!!(a && a.tree)} force=${!!(a && a.force)} → ${r.ok ? '成功' : r.code}`);
    return r;
  });

  handleProtected('pm-priority', async (a) => {
    const pid = Number(a && a.pid), cls = str(a && a.cls, 32);
    if (!validPid(pid) || !validPriority(cls)) return { ok: false, code: 'badArgs' };
    const p = lastProcList.find((x) => x.pid === pid);
    const prot = protectedReason(p ? p.name : '', pid, getSelfPids());
    if (prot) return { ok: false, code: 'protected', reason: prot };
    return procmgr.setPriority(pid, cls);
  });

  handleProtected('pm-services', async () => procmgr.services());

  handleProtected('pm-perf', async () => {
    let cpu: number | null = sched.M.cpu;
    let cores: number[] = [];
    if (ctx.S.privacy.hw) {
      try {
        const cl = await ctx.si.currentLoad();
        cpu = cl.currentLoad;
        cores = (cl.cpus || []).map((c: any) => c.load || 0);
      } catch (_) {}
    }
    const total = os.totalmem(), used = total - os.freemem();
    return { hwOn: ctx.S.privacy.hw, netOn: ctx.S.privacy.net, cpu, cores, mem: { used, total }, rx: sched.M.rx, tx: sched.M.tx };
  });

  handleProtected('pm-reveal', (a) => {
    const pid = Number(a && a.pid);
    const p = lastProcList.find((x) => x.pid === pid);
    if (!p || !p.path || !path.isAbsolute(p.path) || !fs.existsSync(p.path)) return false;
    shell.showItemInFolder(p.path);
    return true;
  });

  handleProtected('open-taskmgr', () => { if (process.platform !== 'win32') return false; execFile('taskmgr.exe', [], { windowsHide: false }, () => {}); return true; });

  /* ---------- 驱动更新（v1.5+） ---------- */
  handleProtected('drv-scan', async () => drivers.scanLocal());
  handleProtected('drv-online', async () => {
    const r = await drivers.checkOnline();
    ctx.S.lastDrvOnline = r;
    ctx.save('lastDrvOnline');
    return r;
  });
  handleProtected('drv-last-online', () => ctx.S.lastDrvOnline || null);
  handleProtected('open-optional-updates', () => { if (process.platform !== 'win32') return false; shell.openExternal('ms-settings:windowsupdate-optionalupdates'); return true; });
  handleProtected('open-devmgmt', () => { if (process.platform !== 'win32') return false; execFile('mmc.exe', ['devmgmt.msc'], { windowsHide: false }, () => {}); return true; });

  /* ---------- 磁盘整理（v1.5+） ---------- */
  handleProtected('disk-analyze', async () => {
    const rep = await diskopt.analyze();
    lastDiskReport = rep;
    return rep;
  });
  handleProtected('disk-frag', async (a) => diskopt.fragmentation(str(a && a.letter, 4)));
  handleProtected('disk-optimize', async (a) => {
    const letter = str(a && a.letter, 4).toUpperCase();
    const rep = lastDiskReport || await diskopt.analyze();
    const vol = rep.vols.find((v) => v.letter === letter);
    if (!vol) return { ok: false, error: t('err.args') };
    return diskopt.optimize(vol.letter, vol.media, { admin: rep.admin, onBattery: sched.M.onBattery });
  });
  handleProtected('disk-cancel', () => { diskopt.cancel(); return true; });
  handleProtected('disk-state', () => diskopt.state());
  handleProtected('open-dfrgui', () => { if (process.platform !== 'win32') return false; execFile('dfrgui.exe', [], { windowsHide: false }, () => {}); return true; });

  /* ---------- 温度与节能（v1.5+） ---------- */
  handleProtected('power-status', async () => {
    const st = await powerMod.status();
    return {
      ...st,
      hwOn: ctx.S.privacy.hw,
      temp: sched.M.temp,
      onBattery: sched.M.onBattery,
      battery: sched.M.batteryPct,
      backup: ctx.S.powerBackup ? { at: ctx.S.powerBackup.at } : null,
      auto: ctx.powerAuto,
      safe: ctx.SAFE
    };
  });
  handleProtected('power-set-plan', async (a) => {
    if (ctx.SAFE) return { ok: false, error: t('err.notAllowed') };
    const st = await powerMod.status();
    if (!st.ok) return { ok: false, error: st.error };
    if (!ctx.S.powerBackup) { ctx.S.powerBackup = { at: Date.now(), scheme: st.active, max: st.max, cool: st.cool }; ctx.save('powerBackup'); }
    return powerMod.setPlan(str(a && a.guid, 64), st.plans);
  });
  handleProtected('power-cool', async (a) => {
    if (ctx.SAFE) return { ok: false, error: t('err.notAllowed') };
    const st = await powerMod.status();
    if (!st.ok) return { ok: false, error: st.error };
    if (!ctx.S.powerBackup) { ctx.S.powerBackup = { at: Date.now(), scheme: st.active, max: st.max, cool: st.cool }; ctx.save('powerBackup'); }
    return powerMod.applyCooling(clamp(a && a.pct, 50, 100, 99), st);
  });
  handleProtected('power-restore', async () => {
    if (!ctx.S.powerBackup) return { ok: false, error: t('err.args') };
    const st = await powerMod.status();
    const r = await powerMod.restore(ctx.S.powerBackup, st.plans);
    if (r.ok) { ctx.powerAuto = { cooling: false, saver: false }; }
    return r;
  });

  /* ---------- 病毒查杀 Microsoft Defender（v1.5+） ---------- */
  handleProtected('def-status', async () => defender.readStatus());
  handleProtected('def-threats', async () => defender.readThreats());
  handleProtected('def-state', () => defender.machine.state());
  handleProtected('def-scan', async (a) => {
    const type = str(a && a.type, 16);
    const targetPath = str(a && a.path, 500);
    return defender.startScan(type, targetPath, (ok, err) => {
      win.notify(t('n.scan.t', { res: ok ? '' : ' (' + (err || t('def.err.other')) + ')' }), '');
    });
  });
  handleProtected('def-pick', async (a) => {
    const folder = !!(a && a.folder);
    const r = await dialog.showOpenDialog(win.getDash(), {
      title: folder ? t('dlg.pickFolder') : t('dlg.pickFile'),
      properties: [folder ? 'openDirectory' : 'openFile']
    });
    if (r.canceled || !r.filePaths[0]) return { ok: false, cancelled: true };
    return defender.startScan('custom', r.filePaths[0], (ok, err) => {
      win.notify(t('n.scan.t', { res: ok ? '' : ' (' + (err || t('def.err.other')) + ')' }), '');
    });
  });
  handleProtected('def-stop', () => { defender.stopWaiting(); return true; });
  handleProtected('def-update', async () => defender.updateSignatures());
  handleProtected('open-def-history', () => { if (process.platform !== 'win32') return false; shell.openExternal('windowsdefender://threat/'); return true; });

  /* ---------- 网络连接与数据库 ---------- */
  handleProtected('get-adapters', async () => {
    if (!ctx.S.privacy.net) return { disabled: true };
    const l = (await cached('ifs', 20000, () => ctx.si.networkInterfaces())).filter((x: any) => !x.internal).map((x: any) => ({ name: x.iface, type: x.type, speed: x.speed, ip4: x.ip4, up: x.operstate === 'up', virtual: !!x.virtual || VIRT.test(x.iface || '') }));
    try { db.saveAdapters(l); } catch (_) {}
    return { list: l };
  });

  handleProtected('get-records', (a) => {
    const days = [1, 3, 7, 30].includes(a && a.days) ? a.days : 1;
    const base = { today: ctx.S.privacy.net ? db.today() : null, month: ctx.S.privacy.net ? db.month() : null, connOn: ctx.S.privacy.conn };
    return ctx.S.privacy.conn ? { ...base, ...db.connections(days, str(a && a.q)) } : { ...base, rows: [], total: 0, byProc: [], byHost: [] };
  });
  handleProtected('export-csv', async (a) => {
    const days = [1, 3, 7, 30].includes(a && a.days) ? a.days : 1;
    const r = await dialog.showSaveDialog(win.getDash(), { defaultPath: 'netpet-connections.csv', filters: [{ name: 'CSV', extensions: ['csv'] }] });
    if (r.canceled || !r.filePath) return { ok: false };
    fs.writeFileSync(r.filePath, db.toCsv(db.connections(days, str(a && a.q), 100000).rows));
    return { ok: true, path: r.filePath };
  });
  handleProtected('clear-records', () => { db.clearConnections(); sched.clearSeen(); return true; });
  handleProtected('clear-all', () => { db.clearAll(); sched.clearSeen(); return true; });
  handleProtected('backup-db', async () => {
    const r = await dialog.showSaveDialog(win.getDash(), { defaultPath: 'netpet-backup.db', filters: [{ name: 'SQLite', extensions: ['db'] }] });
    if (r.canceled || !r.filePath) return { ok: false };
    try { db.backup(r.filePath); return { ok: true, path: r.filePath }; } catch (e: any) { return { ok: false, msg: String(e.message || e) }; }
  });
  handleProtected('open-data-dir', () => { shell.openPath(app.getPath('userData')); return true; });
  handleProtected('db-status', () => ({ ...db.status(), dataDir: app.getPath('userData'), encAvailable: ctx.ENC.available, encFailed: ctx.ENC.failed }));

  /* ---------- 系统健康 / 启动管理 / 系统更新 / VPN / 清理 ---------- */
  handleProtected('run-security', async () => (ctx.S.privacy.health ? sched.runHealth() : { disabled: true }));
  handleProtected('last-security', () => db.lastHealth());
  handleProtected('get-warnings', () => db.warnings(50));
  handleProtected('quick-scan', async () => {
    if (!ctx.S.privacy.health) return false;
    const ok = await security.quickScan();
    win.notify(t('n.qs.t'), ok ? t('hl.ok') : t('hl.fail'));
    return ok;
  });

  handleProtected('list-startup', async () => startup.list());
  handleProtected('set-startup', async (a) => {
    const id = str(a && a.id, 600);
    if (!id || typeof (a && a.enabled) !== 'boolean') return { ok: false, error: t('err.args') };
    const r = await startup.setEnabled(id, a.enabled);
    ctx.log(`启动项${a.enabled ? '启用' : '禁用'}：${id} → ${r.ok ? '成功' : '失败 ' + r.error}`);
    return r;
  });
  handleProtected('show-startup-file', async (a) => {
    const id = str(a && a.id, 600);
    const cur = await startup.list();
    const it = cur.items.find((x) => x.id === id);
    if (!it || !it.exe || !path.isAbsolute(it.exe) || !fs.existsSync(it.exe)) return false;
    shell.showItemInFolder(it.exe);
    return true;
  });
  handleProtected('open-taskmgr-startup', () => { if (process.platform !== 'win32') return false; execFile('taskmgr.exe', ['/0', '/startup'], { windowsHide: false }, () => {}); return true; });

  handleProtected('check-updates', async (a) => {
    const r = await winupdate.check(!!(a && a.online));
    ctx.S.lastUpdateCheck = r;
    ctx.save('lastUpdateCheck');
    if (r.ok && winupdate.verdict(r) === 'bad') win.notify(t('n.upd.t'), t('n.upd.b'));
    ctx.log(`系统更新检测 online=${!!(a && a.online)} 可用=${r.items.length} 安全=${r.security} 待重启=${r.pendingReboot}${r.error ? ' 错误=' + r.error : ''}`);
    return r;
  });
  handleProtected('last-updates', () => ctx.S.lastUpdateCheck || null);
  handleProtected('open-winupdate', () => { if (process.platform !== 'win32') return false; shell.openExternal('ms-settings:windowsupdate'); return true; });

  handleProtected('vpn-status', () => ({ ...vpn.status(), exe: ctx.S.vpn.exe, config: ctx.S.vpn.config, sysProxy: ctx.S.vpn.sysProxy, safe: ctx.SAFE }));
  handleProtected('vpn-pick', async (a) => {
    const kind = a && a.kind === 'config' ? 'config' : 'exe';
    const r = await dialog.showOpenDialog(win.getDash(), kind === 'exe'
      ? { title: t('dlg.pickSb'), properties: ['openFile'], filters: [{ name: 'sing-box', extensions: ['exe'] }] }
      : { title: t('dlg.pickCfg'), properties: ['openFile'], filters: [{ name: 'JSON', extensions: ['json'] }] });
    if (r.canceled || !r.filePaths[0]) return { ok: false };
    const f = r.filePaths[0];
    if (kind === 'exe' && !vpn.isSingBoxExe(f)) return { ok: false, error: t('vpn.err.name') };
    if (vpn.running()) return { ok: false, error: t('vpn.err.running') };
    ctx.S.vpn[kind] = f;
    ctx.save('vpn');
    return { ok: true, path: f };
  });
  handleProtected('vpn-set', (a) => { if (a && typeof a.sysProxy === 'boolean' && !vpn.running()) { ctx.S.vpn.sysProxy = a.sysProxy; ctx.save('vpn'); } return true; });
  handleProtected('vpn-start', async () => {
    if (ctx.SAFE) return { ok: false, error: t('vpn.err.safe') };
    return vpn.start({ exe: ctx.S.vpn.exe, config: ctx.S.vpn.config, sysProxy: ctx.S.vpn.sysProxy, workDir: path.join(ctx.userDir, 'sing-box') });
  });
  handleProtected('vpn-stop', async () => { await vpn.stop(); return true; });

  handleProtected('scan-junk', async () => cleaner.scanJunk({ netpetLogsDir: path.join(ctx.userDir, 'logs') }));
  handleProtected('clean-junk', async (a) => {
    const ids = Array.isArray(a && a.ids) ? a.ids.filter((x: any) => typeof x === 'string') : [];
    if (!ids.length) return [];
    const res = await cleaner.cleanJunk(ids, { netpetLogsDir: path.join(ctx.userDir, 'logs') });
    ctx.log(`清理系统垃圾：${res.map((r) => `${r.id} 释放 ${(r.freed / 1048576).toFixed(1)}MB/删 ${r.deletedFiles} 个/跳过 ${r.skippedFiles} 个`).join('；')}`);
    return res;
  });

  /* ---------- 宠物成长 / 成就 / 换装 ---------- */
  handleProtected('get-growth', () => {
    const xp = Math.floor(ctx.S.growth.xp), level = Math.floor(Math.sqrt(xp / 30)) + 1, st = db.stats();
    return { xp, level, cur: 30 * (level - 1) ** 2, next: 30 * level ** 2, daysUsed: st.daysUsed, total: st.total };
  });
  handleProtected('get-achievements', () => {
    const done = new Set(sched.getUnlockedAchKeys());
    return [
      { id: 'speed10', name: t('ach.speed10'), desc: t('ach.speed10.d'), done: done.has('speed10') },
      { id: 'speed100', name: t('ach.speed100'), desc: t('ach.speed100.d'), done: done.has('speed100') },
      { id: 'gb10', name: t('ach.gb10'), desc: t('ach.gb10.d'), done: done.has('gb10') },
      { id: 'gb100', name: t('ach.gb100'), desc: t('ach.gb100.d'), done: done.has('gb100') },
      { id: 'week', name: t('ach.week'), desc: t('ach.week.d'), done: done.has('week') },
      { id: 'focus5', name: t('ach.focus5'), desc: t('ach.focus5.d'), done: done.has('focus5') }
    ];
  });
  handleProtected('get-wardrobe', () => {
    const xp = Math.floor(ctx.S.growth.xp), level = Math.floor(Math.sqrt(xp / 30)) + 1;
    return { level, ach: sched.getUnlockedAchKeys(), safe: ctx.SAFE };
  });
}
