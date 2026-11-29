import { app, Notification, powerMonitor } from 'electron';
import os from 'node:os';
import { promises as dns } from 'node:dns';
import * as db from './db';
import * as netmon from './netmon';
import * as security from './security';
import * as fullscreen from './fullscreen';
import * as memtrim from './memtrim';
import { quotaStep, NewProcWatcher, Reminder } from './extras';
import { probeOnce, ProbeState } from './probe';
import { PetStateMachine } from './petstate';
import { hasUsableAddress, sampleSeconds } from './guards';
import { PETS } from '../shared/petlist';

export const VIRT = /loopback|vethernet|vmware|virtualbox|vbox|hyper-v|\btap\b|\btun\b|wintun|wireguard|tailscale|zerotier|clash|sing-?box|sing-?tun|meta|bluetooth|pseudo|npcap|docker|wsl/i;
const LABEL: Record<string, string> = { SLEEP: '空闲中', DOWNLOAD: '↓ 下载中', UPLOAD: '↑ 上传中', TIRED: 'CPU 繁忙', HOT: '温度偏高', SWEAT: '内存紧张', WARNING: '有健康提醒', HAPPY: '', IDLE: '' };
const REMIND = { sit: ['起来活动一下吧', '已经连续用电脑很久了，站起来伸个懒腰、看看远处。'], water: ['该喝水啦', '喝几口水，休息一下眼睛。'] };
const fmt = (b: number) => (b < 1024 ? `${Math.round(b)} B/s` : b < 1048576 ? `${(b / 1024).toFixed(0)} KB/s` : `${(b / 1048576).toFixed(1)} MB/s`);
const isLocal = (ip: string) => !ip || /^(127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|0\.0\.0\.0|::1|::$|fe80|f[cd][0-9a-f]{2}:)/i.test(ip);

export function createScheduler(ctx: any, win: any) {
  const M: any = { rx: null, tx: null, online: true, cpu: null, memPct: null, memUsed: 0, memTotal: os.totalmem(), temp: null, healthBad: false, state: 'IDLE' };
  const fsm = new PetStateMachine();
  const trimTrig = new memtrim.AutoTrigger();
  const reminder = new Reminder();
  const probeSt = new ProbeState();
  const seen = new Map<string, number>(), hostCache = new Map<string, string>();
  let npw: NewProcWatcher | null = null;
  let lastP: any = null, probing = false, remindLabel = '', remindUntil = 0;
  let lastNetAt = 0, tickN = 0, skip = 0, offN = 0, onN = 0, lastTemp = 0, lastHw = 0, lastMemNotify = 0, minBytes = 0, lastPub = '';
  let timer: any = null, connTimer: any = null, watchTimer: any = null, healthTimer: any = null;

  const mutedList = () => (ctx.R.dnd ? Object.keys(ctx.DEFAULTS.anim) : Object.keys(ctx.S.anim).filter((k) => !ctx.S.anim[k]));

  function publish(force: boolean) {
    const noInet = ctx.S.privacy.net && ctx.S.privacy.probe && M.online && (probeSt.value === 'fail' || probeSt.value === 'portal');
    const label = Date.now() < remindUntil && !ctx.R.paused ? remindLabel : ctx.R.paused ? '已暂停监控' : (ctx.S.privacy.net && !M.online) ? '网络已断开' : noInet ? (probeSt.value === 'portal' ? '需要网页登录' : '已连接但上不了网') : LABEL[M.state] || '';
    const p = { state: M.state, label, paused: ctx.R.paused, dnd: ctx.R.dnd, online: ctx.S.privacy.net ? M.online : null, internet: ctx.S.privacy.net && ctx.S.privacy.probe ? probeSt.value : null };
    const key = JSON.stringify(p);
    if (!force && key === lastPub) return;
    lastPub = key; lastP = p; win.sendAll('pstate', p);
  }

  function checkQuota() {
    if (!(ctx.S.quota.gb > 0) || !ctx.S.privacy.net) return;
    const m = db.month(), key = new Date().toISOString().slice(0, 7);
    if (ctx.S.quota.month !== key) { ctx.S.quota.month = key; ctx.S.quota.notified = 0; ctx.save('quota'); }
    const step = quotaStep(m.rx + m.tx, ctx.S.quota.gb, ctx.S.quota.notified);
    if (!step) return;
    ctx.S.quota.notified = step; ctx.save('quota');
    const t = step >= 100 ? '本月流量已用完额度' : '本月流量已用 80%';
    win.notify(t, `本月已用 ${((m.rx + m.tx) / 1073741824).toFixed(1)} GB / 额度 ${ctx.S.quota.gb} GB。`);
    try { db.addWarning(step >= 100 ? 'warn' : 'info', t, ''); } catch (_) {}
    remindLabel = step >= 100 ? '流量超额度了' : '流量快用完了'; remindUntil = Date.now() + 60e3; publish(true);
  }

  async function doTrim(auto: boolean) {
    const r = await memtrim.trim([process.pid, ...app.getAppMetrics().map((m) => m.pid)]);
    ctx.S.lastTrim = { ...r, at: Date.now(), auto }; ctx.save('lastTrim');
    const mb = (x: number) => (x / 1048576).toFixed(0);
    ctx.log(`运行内存清理${auto ? '（自动）' : ''}：处理 ${r.trimmed} 个程序，可用内存增加约 ${mb(Math.max(0, r.before - r.after))}MB${r.error ? ' 错误=' + r.error : ''}`);
    if (auto && r.ok) win.notify('已自动整理运行内存', `内存占用 ${((r.after / os.totalmem()) * 100).toFixed(0)}%（整理前 ${((r.before / os.totalmem()) * 100).toFixed(0)}%）。没有关闭任何程序。`);
    return ctx.S.lastTrim;
  }

  function setRuntime(p: any) {
    if (typeof p.paused === 'boolean') { ctx.R.paused = p.paused; fsm.reset(Date.now()); }
    if (typeof p.dnd === 'boolean') { ctx.R.dnd = p.dnd; fsm.setMuted(mutedList()); }
    const pet = win.getPet();
    if (typeof p.passthrough === 'boolean' && pet) { ctx.R.passthrough = p.passthrough; pet.setIgnoreMouseEvents(ctx.R.passthrough, { forward: true }); }
    win.sendAll('runtime', { ...ctx.R }); publish(true); win.refreshMenu();
  }

  function onPrivacyChanged() {
    if (!ctx.S.privacy.conn) seen.clear();
    if (!ctx.S.privacy.probe) probeSt.reset();
    if (ctx.S.privacy.fullscreenHide) fullscreen.start((hidden) => { ctx.R.fsHidden = hidden; win.syncVisibility(); });
    else { fullscreen.stop(); ctx.R.fsHidden = false; win.syncVisibility(); }
    fsm.reset(Date.now()); publish(true);
  }

  function applyPatch(p: any) {
    p = p && typeof p === 'object' ? p : {};
    if (p.privacy && typeof p.privacy === 'object') {
      for (const k of Object.keys(ctx.DEFAULTS.privacy)) if (typeof p.privacy[k] === 'boolean') ctx.S.privacy[k] = p.privacy[k];
      if (!ctx.SAFE) ctx.save('privacy'); onPrivacyChanged();
    }
    if (typeof p.compact === 'boolean') { ctx.S.compact = p.compact; win.resizePet(); ctx.save('compact'); win.sendAll('settings', { pet: ctx.S.pet, compact: ctx.S.compact }); }
    if (typeof p.autostart === 'boolean') app.setLoginItemSettings({ openAtLogin: p.autostart });
    if (typeof p.alwaysOnTop === 'boolean') { ctx.S.alwaysOnTop = p.alwaysOnTop; const pet = win.getPet(); if (pet) pet.setAlwaysOnTop(p.alwaysOnTop, 'screen-saver'); ctx.save('alwaysOnTop'); }
    if ([80, 85, 90, 95].includes(p.memAlert)) { ctx.S.memAlert = p.memAlert; ctx.save('memAlert'); }
    if ([7, 30, 90].includes(p.retentionDays)) { ctx.S.retentionDays = p.retentionDays; try { db.prune(ctx.S.retentionDays); } catch (_) {} ctx.save('retentionDays'); }
    if (typeof p.pet === 'string' && PETS.some((x) => x.id === p.pet)) { ctx.S.pet = p.pet; win.sendAll('settings', { pet: ctx.S.pet }); ctx.save('pet'); }
    if (p.quota && typeof p.quota === 'object') { const g = Number(p.quota.gb); if (Number.isFinite(g) && g >= 0 && g <= 100000) { ctx.S.quota.gb = Math.round(g); ctx.S.quota.notified = 0; ctx.save('quota'); checkQuota(); } }
    if (p.remind && typeof p.remind === 'object') {
      if ([0, 30, 45, 60, 90, 120].includes(p.remind.sit)) ctx.S.remind.sit = p.remind.sit;
      if ([0, 30, 45, 60, 90, 120].includes(p.remind.water)) ctx.S.remind.water = p.remind.water;
      reminder.reset(); ctx.save('remind');
    }
    if (p.newProc && typeof p.newProc.on === 'boolean') {
      ctx.S.newProc.on = p.newProc.on;
      if (ctx.S.newProc.on) { ctx.S.newProc.learnUntil = Date.now() + 24 * 3600e3; ctx.S.newProc.known = []; npw = null; }
      ctx.save('newProc');
    }
    if (p.memTrim && typeof p.memTrim === 'object') {
      if (typeof p.memTrim.auto === 'boolean') { ctx.S.memTrim.auto = p.memTrim.auto; trimTrig.reset(); }
      if ([80, 85, 90, 95].includes(p.memTrim.threshold)) ctx.S.memTrim.threshold = p.memTrim.threshold;
      ctx.save('memTrim');
    }
    if (p.anim && typeof p.anim === 'object') {
      for (const k of Object.keys(ctx.DEFAULTS.anim)) if (typeof p.anim[k] === 'boolean') ctx.S.anim[k] = p.anim[k];
      fsm.setMuted(mutedList()); ctx.save('anim');
    }
    win.refreshMenu();
  }

  async function readNet() {
    if (process.platform === 'win32') {
      const r = netmon.rate();
      if (r) return r;
      if (Date.now() - ctx.startedAt < 8000) return { rx: 0, tx: 0 };
    }
    const up = ((await ctx.si.networkStats()) as any[]).filter((s: any) => s.operstate === 'up');
    const phys = up.filter((s) => !VIRT.test(s.iface || '')), use = phys.length ? phys : up;
    let rx = 0, tx = 0;
    for (const s of use) { rx += s.rx_sec > 0 ? s.rx_sec : 0; tx += s.tx_sec > 0 ? s.tx_sec : 0; }
    return rx > 5e9 || tx > 5e9 ? { rx: 0, tx: 0 } : { rx, tx };
  }

  const hasIPv4 = () => hasUsableAddress(os.networkInterfaces() as any);
  const netEvent = (up: boolean) => { const t = up ? '网络已恢复' : '网络已断开'; win.notify(t, up ? '网络连接已恢复。' : '检测不到可用的网络连接。'); try { db.addWarning('info', t, ''); } catch (_) {} };
  const inetEvent = (r: string) => {
    const t = r === 'ok' ? '已恢复上网' : r === 'portal' ? '这个网络需要网页登录' : '已连接网络，但上不了网';
    const b = r === 'ok' ? '联网检测正常。' : r === 'portal' ? '打开浏览器访问任意网页，按提示登录 Wi-Fi。' : '本机有网络连接，但访问不到互联网。可检查路由器/宽带或代理设置。';
    win.notify(t, b); try { db.addWarning('info', t, ''); } catch (_) {}
  };

  async function tick() {
    tickN++;
    const now = Date.now();
    if (!ctx.R.paused) {
      if (ctx.S.privacy.net) {
        try {
          const n = await readNet();
          const dt = sampleSeconds(now, lastNetAt); lastNetAt = now;
          if (skip > 0) { skip--; M.rx = 0; M.tx = 0; } else { M.rx = n.rx; M.tx = n.tx; db.addTraffic(n.rx * dt, n.tx * dt); minBytes += (n.rx + n.tx) * dt; }
        } catch (_) { M.rx = 0; M.tx = 0; }
        const o = hasIPv4();
        if (o === M.online) { offN = onN = 0; }
        else if (o) { if (++onN >= 2) { M.online = true; onN = 0; netEvent(true); } }
        else if (++offN >= 2) { M.online = false; offN = 0; netEvent(false); }
        if (!M.online) { M.rx = 0; M.tx = 0; probeSt.reset(); }
        else if (ctx.S.privacy.probe && !probing && (tickN % 30 === 1 || (probeSt.value === null && tickN % 5 === 1))) {
          probing = true;
          probeOnce().then((r) => { const prev = probeSt.value; if (probeSt.push(r)) { if (prev !== null || r !== 'ok') inetEvent(r); publish(true); } }).finally(() => { probing = false; });
        }
      } else { M.rx = M.tx = null; }
      if (ctx.S.privacy.hw && tickN % 3 === 0) {
        try {
          M.cpu = (await ctx.si.currentLoad()).currentLoad; M.memTotal = os.totalmem(); M.memUsed = M.memTotal - os.freemem(); M.memPct = (M.memUsed / M.memTotal) * 100;
          if (now - lastTemp > 20000) { lastTemp = now; try { const t = await ctx.si.cpuTemperature(); M.temp = t && t.main > 0 ? t.main : null; } catch (_) {} }
          const smp = { cpu: M.cpu, used: M.memUsed, total: M.memTotal, pct: M.memPct, temp: M.temp };
          win.sendDash('sample', smp); win.sendPanel('sample', smp);
          if (now - lastHw > 60000) { lastHw = now; try { db.addHardware(now, M.cpu, M.memPct, M.temp); } catch (_) {} }
          if (ctx.S.memTrim.auto && trimTrig.update(now, M.memPct, ctx.S.memTrim.threshold)) doTrim(true).catch(() => {});
          if (M.memPct >= ctx.S.memAlert && now - lastMemNotify > 10 * 60e3) { lastMemNotify = now; win.notify('内存使用率偏高', `当前内存占用 ${M.memPct.toFixed(0)}%。可以在面板里查看占用排行。`); }
        } catch (_) {}
      } else if (!ctx.S.privacy.hw) { M.cpu = M.memPct = M.temp = null; }
    }
    const input = ctx.R.paused ? { rx: null, tx: null, cpu: null, memPct: null, temp: null, memAlert: ctx.S.memAlert, warning: false }
      : { rx: M.rx, tx: M.tx, cpu: M.cpu, memPct: M.memPct, temp: M.temp, memAlert: ctx.S.memAlert, warning: M.healthBad };
    M.state = fsm.update(now, input);
    publish(false);
    if (ctx.S.privacy.net && !ctx.R.paused) {
      win.sendAll('speed', { rx: M.rx, tx: M.tx, online: M.online });
      win.setTrayTip(`NetPet\n↓ ${fmt(M.rx)}\n↑ ${fmt(M.tx)}`);
    } else {
      win.sendAll('speed', { rx: null, tx: null, online: null });
      win.setTrayTip(ctx.R.paused ? 'NetPet（已暂停监控）' : 'NetPet');
    }
    ctx.maybeClearFlag(tickN);
    if (tickN % 60 === 0) { try { db.flush(); } catch (_) {} try { checkQuota(); } catch (_) {} }
    if (tickN % 30 === 0 && (ctx.S.remind.sit > 0 || ctx.S.remind.water > 0)) {
      reminder.sitMin = ctx.S.remind.sit; reminder.waterMin = ctx.S.remind.water;
      let idle = 0; try { idle = powerMonitor.getSystemIdleTime(); } catch (_) {}
      for (const k of reminder.tick(now, idle, ctx.R.dnd || ctx.R.paused || ctx.R.fsHidden || ctx.R.userHidden)) {
        remindLabel = REMIND[k][0]; remindUntil = now + 20e3; publish(true);
        try { if (Notification.isSupported()) new Notification({ title: REMIND[k][0], body: REMIND[k][1], silent: true }).show(); } catch (_) {}
      }
    }
    if (remindUntil && now >= remindUntil) { remindUntil = 0; publish(true); }
    if (tickN % 3600 === 0) { try { db.prune(ctx.S.retentionDays); } catch (_) {} }
    if (tickN % 60 === 0 && !ctx.R.paused && (ctx.S.privacy.net || ctx.S.privacy.hw)) { ctx.S.growth.xp += 1 + (minBytes / 1e9) * 5; minBytes = 0; if (tickN % 300 === 0) ctx.save('growth'); }
  }

  const loop = async () => {
    const t0 = Date.now();
    try { await tick(); } catch (e: any) { ctx.log('tick 出错 ' + (e && e.message)); }
    const d = Date.now() - t0;
    if (d > 3000) ctx.log(`tick 耗时 ${d}ms`);
    if (!ctx.quitting) timer = setTimeout(loop, 1000);
  };

  function noteFor(c: any) {
    const p = Number(c.peerPort);
    if (security.NOTABLE_PORTS[p]) return `使用了${security.NOTABLE_PORTS[p]}（仅供参考，不代表一定有问题）`;
    if (/^(wscript|cscript|mshta|rundll32)/i.test(c.process || '')) return '由脚本/系统工具发起的连接（仅供参考）';
    return '';
  }

  async function resolveHost(ip: string) {
    if (!ctx.S.privacy.dns) return '';
    if (hostCache.has(ip)) return hostCache.get(ip);
    hostCache.set(ip, '');
    try { const n: any = await Promise.race([dns.reverse(ip), new Promise((_, r) => setTimeout(() => r(new Error('t')), 1500))]); hostCache.set(ip, n[0] || ''); } catch (_) {}
    return hostCache.get(ip);
  }

  async function connTick() {
    if (ctx.R.paused || !ctx.S.privacy.conn) return;
    try {
      const now = Date.now(), fresh: any[] = [];
      for (const c of await ctx.si.networkConnections()) {
        if (c.state !== 'ESTABLISHED' || isLocal(c.peerAddress)) continue;
        const key = `${c.process || c.pid}|${c.peerAddress}|${c.peerPort}`, isNew = !seen.has(key);
        seen.set(key, now); if (isNew) fresh.push(c);
      }
      const rows = await Promise.all(fresh.map(async (c) => ({ t: now, proc: c.process || `PID ${c.pid}`, pid: c.pid, ip: c.peerAddress, port: Number(c.peerPort), host: await resolveHost(c.peerAddress), proto: c.protocol, note: noteFor(c) })));
      db.addConnections(rows);
      if (ctx.S.newProc.on && rows.length) {
        if (!npw) npw = new NewProcWatcher(ctx.S.newProc.known, ctx.S.newProc.learnUntil);
        const before = npw.known.size;
        for (const p of npw.see(now, rows.map((r) => r.proc))) {
          const r = rows.find((x) => x.proc === p)!;
          win.notify('有程序第一次联网', `${p} → ${r.host || r.ip}:${r.port}。如果你不认识这个程序，可以在 网络统计 → 连接记录 里查看。`);
          try { db.addWarning('info', `${p} 第一次联网`, `${r.ip}:${r.port}`); } catch (_) {}
        }
        if (npw.known.size !== before) { ctx.S.newProc.known = npw.list(); ctx.save('newProc'); }
      }
      for (const [k, t] of seen) if (now - t > 10 * 60e3) seen.delete(k);
    } catch (_) {}
  }

  async function runHealth() {
    const rep = await security.run(ctx.si, { memPct: M.memPct, cpu: M.cpu, baseline: (k: string) => ctx.S.baselines[k], setBaseline: (k: string, v: any) => { ctx.S.baselines[k] = v; } });
    ctx.save('baselines');
    try { db.addHealth(rep); for (const i of rep.items) if (i.status === 'bad' || i.status === 'warn') db.addWarning(i.status, i.title, i.detail); } catch (_) {}
    const wasBad = M.healthBad;
    M.healthBad = rep.items.some((i) => i.status === 'bad');
    if (M.healthBad && !wasBad) win.notify('系统健康检查发现异常项', '打开主面板 → 系统健康 查看依据和建议。');
    fsm.update(Date.now(), { rx: M.rx, tx: M.tx, cpu: M.cpu, memPct: M.memPct, temp: M.temp, memAlert: ctx.S.memAlert, warning: M.healthBad });
    return rep;
  }

  ctx.publish = publish; ctx.doTrim = doTrim; ctx.setRuntime = setRuntime; ctx.applyPatch = applyPatch;

  function start() {
    fsm.setMuted(mutedList());
    if (ctx.S.privacy.fullscreenHide) onPrivacyChanged();
    if (process.platform === 'win32') netmon.ensure();
    loop();
    connTimer = setInterval(connTick, 8000);
    watchTimer = setInterval(win.ensurePetVisible, 10000);
    if (ctx.S.privacy.health) setTimeout(() => { runHealth().catch(() => {}); }, 30000);
    healthTimer = setInterval(() => { if (ctx.S.privacy.health && !ctx.R.paused) runHealth().catch(() => {}); }, 6 * 3600e3);
  }

  function stop() {
    clearTimeout(timer); clearInterval(connTimer); clearInterval(watchTimer); clearInterval(healthTimer);
  }

  return {
    M, start, stop, publish, doTrim, setRuntime, applyPatch, runHealth,
    getLastP: () => lastP, getTickN: () => tickN, clearSeen: () => seen.clear(),
    onResume: () => { skip = 3; fsm.reset(Date.now()); }
  };
}
