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
import { petSize, clampPetBounds } from './petgeom';
import { VIRT } from './scheduler';

const clamp = (v: any, a: number, b: number, d: number) => { v = Number(v); return Number.isFinite(v) ? Math.min(b, Math.max(a, Math.round(v))) : d; };
const str = (v: any, n = 100) => (typeof v === 'string' ? v.slice(0, n) : '');

export function setupIpc(ctx: any, win: any, sched: any) {
  let dragO: number[] | null = null;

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
      pet.setBounds(ctx.S.bounds); ctx.save('bounds');
    }
  });
  on('pet-click', win.togglePanel);
  on('pet-dblclick', () => win.openDashboard());
  on('pet-menu', () => { const pet = win.getPet(); if (pet && !pet.isDestroyed()) win.buildMenu().popup({ window: pet }); });
  on('panel-open-main', () => win.openDashboard());
  on('pet-ready', () => { ctx.petReady = true; ctx.maybeClearFlag(sched.getTickN()); });

  const cache: any = { disks: [0, []], gpu: [0, []], ifs: [0, []], bat: [0, null], procs: [0, null] };
  const cached = async (k: string, ms: number, fn: () => Promise<any>) => {
    if (Date.now() - cache[k][0] > ms) {
      try { cache[k] = [Date.now(), await fn()]; } catch (_) { cache[k] = [Date.now(), k === 'bat' ? null : []]; }
    }
    return cache[k][1];
  };

  /* ---------- 公开通道（解锁前允许） ---------- */
  handlePublic('lock-status', () => !!ctx.S.lock);
  handlePublic('unlock', (pw) => {
    if (!ctx.S.lock) { ctx.unlocked = true; return true; }
    ctx.unlocked = secure.verifyPassword(str(pw, 64), ctx.S.lock);
    return ctx.unlocked;
  });
  handlePublic('get-settings', () => ({
    privacy: ctx.S.privacy, memTrim: ctx.S.memTrim, quota: ctx.S.quota, remind: ctx.S.remind,
    newProc: { on: ctx.S.newProc.on, learnUntil: ctx.S.newProc.learnUntil, count: ctx.S.newProc.known.length },
    compact: ctx.S.compact, alwaysOnTop: ctx.S.alwaysOnTop, retentionDays: ctx.S.retentionDays,
    pet: ctx.S.pet, memAlert: ctx.S.memAlert, anim: ctx.S.anim,
    autostart: app.getLoginItemSettings().openAtLogin, safe: ctx.SAFE, hasLock: !!ctx.S.lock,
    packaged: app.isPackaged, onboarded: ctx.S.onboarded, version: app.getVersion(), dataDir: app.getPath('userData')
  }));
  handlePublic('ack-privacy', () => { ctx.S.onboarded = true; ctx.save('onboarded'); return true; });
  handlePublic('get-pstate', () => sched.getLastP());
  handlePublic('get-runtime', () => ({ ...ctx.R, state: sched.M.state }));
  handlePublic('get-pet-status', () => {
    const pet = win.getPet();
    return { userHidden: ctx.R.userHidden, fsHidden: ctx.R.fsHidden, fullscreenHide: !!ctx.S.privacy.fullscreenHide, bounds: ctx.S.bounds, visible: !!(pet && !pet.isDestroyed() && pet.isVisible()) };
  });
  handlePublic('get-system', async () => {
    const out: any = { today: ctx.S.privacy.net ? db.today() : null, month: ctx.S.privacy.net ? db.month() : null, netOn: ctx.S.privacy.net, hwOn: ctx.S.privacy.hw, uptime: os.uptime(), quotaGB: ctx.S.quota.gb };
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
    ctx.save('lock'); ctx.unlocked = true; return !!ctx.S.lock;
  });
  handleProtected('set-settings', (p) => { sched.applyPatch(p); return true; });
  handleProtected('set-runtime', (p) => { sched.setRuntime(p && typeof p === 'object' ? p : {}); return true; });
  handleProtected('reset-pet', () => win.resetPet());
  handleProtected('exit-safe', () => {
    try { fs.unlinkSync(ctx.flagPath); } catch (_) {}
    try { fs.unlinkSync(ctx.safeFile); } catch (_) {}
    app.relaunch({ args: process.argv.slice(1).filter((a) => a !== '--safe') }); app.quit(); return true;
  });

  handleProtected('trim-mem', async () => sched.doTrim(false));
  handleProtected('last-trim', () => ctx.S.lastTrim || null);
  handleProtected('check-self-update', async () => { const r = await selfupdate.check(app.getVersion()); ctx.S.lastSelfUpd = r; ctx.save('lastSelfUpd'); ctx.log(`检查新版本：${r.ok ? (r.newer ? '有新版本 ' + r.latest : '已是最新') : r.error}`); return r; });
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
        uptimeH: Math.round(os.uptime() / 3600), safe: ctx.SAFE, packaged: app.isPackaged, locale: app.getLocale(),
        displays: screen.getAllDisplays().map((d) => ({ bounds: d.bounds, scale: d.scaleFactor })), gpu: app.getGPUFeatureStatus(),
        db: { ...db.status(), path: undefined }, encAvailable: ctx.ENC.available, encFailed: ctx.ENC.failed,
        settings: { privacy: ctx.S.privacy, compact: ctx.S.compact, alwaysOnTop: ctx.S.alwaysOnTop, retentionDays: ctx.S.retentionDays, memAlert: ctx.S.memAlert, memTrim: ctx.S.memTrim, quotaGB: ctx.S.quota.gb, remind: ctx.S.remind, newProcOn: ctx.S.newProc.on, hasLock: !!ctx.S.lock, vpnConfigured: !!(ctx.S.vpn.exe && ctx.S.vpn.config), pet: ctx.S.pet },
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
      return ok ? { ok: true, path: r.filePath } : { ok: false, msg: '压缩失败' };
    } finally { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) {} }
  });

  handleProtected('get-processes', async () => {
    if (!ctx.S.privacy.proc) return { disabled: true };
    const l = (await cached('procs', 10000, async () => (await ctx.si.processes()).list)).filter((x: any) => x.name).map((x: any) => ({ pid: x.pid, name: x.name, mem: x.memRss * 1024, cpu: x.cpu }));
    return { byMem: [...l].sort((a, b) => b.mem - a.mem).slice(0, 8), byCpu: [...l].sort((a, b) => b.cpu - a.cpu).slice(0, 8) };
  });
  handleProtected('get-adapters', async () => {
    if (!ctx.S.privacy.net) return { disabled: true };
    const l = (await cached('ifs', 20000, () => ctx.si.networkInterfaces())).filter((x: any) => !x.internal).map((x: any) => ({ name: x.iface, type: x.type, speed: x.speed, ip4: x.ip4, up: x.operstate === 'up', virtual: !!x.virtual || VIRT.test(x.iface || '') }));
    try { db.saveAdapters(l); } catch (_) {}
    return { list: l };
  });
  handleProtected('open-taskmgr', () => { if (process.platform !== 'win32') return false; execFile('taskmgr.exe', [], { windowsHide: false }, () => {}); return true; });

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

  handleProtected('run-security', async () => (ctx.S.privacy.health ? sched.runHealth() : { disabled: true }));
  handleProtected('last-security', () => db.lastHealth());
  handleProtected('get-warnings', () => db.warnings(50));
  handleProtected('quick-scan', async () => {
    if (!ctx.S.privacy.health) return false;
    const ok = await security.quickScan();
    win.notify('Defender 快速扫描', ok ? '扫描完成，结果请在 Windows 安全中心查看。' : '扫描没有成功完成（可能需要管理员权限）。');
    return ok;
  });

  handleProtected('list-startup', async () => startup.list());
  handleProtected('set-startup', async (a) => {
    const id = str(a && a.id, 600); if (!id || typeof (a && a.enabled) !== 'boolean') return { ok: false, error: '参数不对' };
    const r = await startup.setEnabled(id, a.enabled);
    ctx.log(`启动项${a.enabled ? '启用' : '禁用'}：${id} → ${r.ok ? '成功' : '失败 ' + r.error}`);
    return r;
  });
  handleProtected('show-startup-file', async (a) => {
    const id = str(a && a.id, 600); const cur = await startup.list();
    const it = cur.items.find((x) => x.id === id);
    if (!it || !it.exe || !path.isAbsolute(it.exe) || !fs.existsSync(it.exe)) return false;
    shell.showItemInFolder(it.exe); return true;
  });
  handleProtected('open-taskmgr-startup', () => { if (process.platform !== 'win32') return false; execFile('taskmgr.exe', ['/0', '/startup'], { windowsHide: false }, () => {}); return true; });

  handleProtected('check-updates', async (a) => {
    const r = await winupdate.check(!!(a && a.online));
    ctx.S.lastUpdateCheck = r; ctx.save('lastUpdateCheck');
    if (r.ok && winupdate.verdict(r) === 'bad') win.notify('有重要的系统安全更新', '打开主面板 → 系统更新 查看，并在 Windows 更新里安装。');
    ctx.log(`系统更新检测 online=${!!(a && a.online)} 可用=${r.items.length} 安全=${r.security} 待重启=${r.pendingReboot}${r.error ? ' 错误=' + r.error : ''}`);
    return r;
  });
  handleProtected('last-updates', () => ctx.S.lastUpdateCheck || null);
  handleProtected('open-winupdate', () => { if (process.platform !== 'win32') return false; shell.openExternal('ms-settings:windowsupdate'); return true; });

  handleProtected('vpn-status', () => ({ ...vpn.status(), exe: ctx.S.vpn.exe, config: ctx.S.vpn.config, sysProxy: ctx.S.vpn.sysProxy, safe: ctx.SAFE }));
  handleProtected('vpn-pick', async (a) => {
    const kind = a && a.kind === 'config' ? 'config' : 'exe';
    const r = await dialog.showOpenDialog(win.getDash(), kind === 'exe'
      ? { title: '选择 sing-box.exe', properties: ['openFile'], filters: [{ name: 'sing-box', extensions: ['exe'] }] }
      : { title: '选择 sing-box 配置文件', properties: ['openFile'], filters: [{ name: 'JSON', extensions: ['json'] }] });
    if (r.canceled || !r.filePaths[0]) return { ok: false };
    const f = r.filePaths[0];
    if (kind === 'exe' && !vpn.isSingBoxExe(f)) return { ok: false, error: '文件名需以 sing-box 开头（例如 sing-box.exe）。' };
    if (vpn.running()) return { ok: false, error: '请先断开再更换。' };
    ctx.S.vpn[kind] = f; ctx.save('vpn'); return { ok: true, path: f };
  });
  handleProtected('vpn-set', (a) => { if (a && typeof a.sysProxy === 'boolean' && !vpn.running()) { ctx.S.vpn.sysProxy = a.sysProxy; ctx.save('vpn'); } return true; });
  handleProtected('vpn-start', async () => {
    if (ctx.SAFE) return { ok: false, error: '安全模式下不启动 VPN。' };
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

  handleProtected('get-growth', () => {
    const xp = Math.floor(ctx.S.growth.xp), level = Math.floor(Math.sqrt(xp / 30)) + 1, st = db.stats();
    return { xp, level, cur: 30 * (level - 1) ** 2, next: 30 * level ** 2, daysUsed: st.daysUsed, total: st.total };
  });
  handleProtected('get-achievements', () => {
    const s = db.stats(), MB = 1048576, GB = 1073741824;
    return [
      { name: '速度先锋', desc: '下载速度达到 10 MB/s', done: s.peakRx >= 10 * MB },
      { name: '破百兆', desc: '下载速度达到 100 MB/s', done: s.peakRx >= 100 * MB },
      { name: '流量小仓鼠', desc: '累计用掉 10 GB 流量', done: s.total >= 10 * GB },
      { name: '流量鲸鱼', desc: '累计用掉 100 GB 流量', done: s.total >= 100 * GB },
      { name: '陪伴一周', desc: '小宠物陪你满 7 天', done: s.daysUsed >= 7 }
    ];
  });
}
