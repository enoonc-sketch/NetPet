import { app, Notification, powerMonitor } from 'electron';
import os from 'node:os';
import { promises as dns } from 'node:dns';
import * as db from './db';
import * as netmon from './netmon';
import * as security from './security';
import * as fullscreen from './fullscreen';
import * as memtrim from './memtrim';
import * as focusMod from './focus';
import * as speedalert from './speedalert';
import * as weeklyMod from './weekly';
import * as powerMod from './power';
import * as diskopt from './diskopt';
import * as defender from './defender';
import { idleTaskEligible, WEEK_MS } from './sched';
import { quotaStep, NewProcWatcher, Reminder } from './extras';
import { probeOnce, ProbeState } from './probe';
import { PetStateMachine } from './petstate';
import { hasUsableAddress, sampleSeconds } from './guards';
import { PETS } from '../shared/petlist';
import { normalizeHotkey, normalizeProcHotkey } from '../shared/hotkey';
import { localDay } from '../shared/report';
import { sanitizeLook } from '../shared/wardrobe';
import { LANG_SETTINGS, t } from '../shared/i18n';

export const VIRT = /loopback|vethernet|vmware|virtualbox|vbox|hyper-v|\btap\b|\btun\b|wintun|wireguard|tailscale|zerotier|clash|sing-?box|sing-?tun|meta|bluetooth|pseudo|npcap|docker|wsl/i;
const fmt = (b: number) => (b < 1024 ? `${Math.round(b)} B/s` : b < 1048576 ? `${(b / 1024).toFixed(0)} KB/s` : `${(b / 1048576).toFixed(1)} MB/s`);
const isLocal = (ip: string) => !ip || /^(127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|0\.0\.0\.0|::1|::$|fe80|f[cd][0-9a-f]{2}:)/i.test(ip);

export function createScheduler(ctx: any, win: any) {
  const M: any = {
    rx: null, tx: null, online: true, cpu: null, memPct: null, memUsed: 0,
    memTotal: os.totalmem(), temp: null, healthBad: false, state: 'IDLE',
    onBattery: false, batteryPct: null as number | null
  };
  const fsm = new PetStateMachine();
  const trimTrig = new memtrim.AutoTrigger();
  const reminder = new Reminder();
  const probeSt = new ProbeState();
  const focusTimer = new focusMod.FocusTimer(ctx.S.focus);
  const spAlert = new speedalert.SpeedAlert();
  const thermalGuard = new powerMod.ThermalGuard();
  const batGuard = new powerMod.BatterySaverGuard();
  const seen = new Map<string, number>(), hostCache = new Map<string, string>();
  let npw: NewProcWatcher | null = null;
  let lastP: any = null, probing = false, remindLabel = '', remindUntil = 0;
  let lastNetAt = 0, tickN = 0, skip = 0, offN = 0, onN = 0, lastTemp = 0, lastHw = 0, lastMemNotify = 0, lastBatCheck = 0, minBytes = 0, lastPub = '';
  let lastTrimAt = 0, autoTrimBusy = false, autoDiskBusy = false, autoDefBusy = false;
  let timer: any = null, connTimer: any = null, watchTimer: any = null, healthTimer: any = null;

  const mutedList = () => (ctx.R.dnd ? Object.keys(ctx.DEFAULTS.anim) : Object.keys(ctx.S.anim).filter((k) => !ctx.S.anim[k]));
  const getSelfPids = () => [process.pid, ...app.getAppMetrics().map((m) => m.pid)];

  function focusToday() {
    const k = localDay(Date.now());
    try {
      const c = db.counters(k, k);
      return { n: c['focus_n'] || 0, min: c['focus_min'] || 0 };
    } catch (_) { return { n: 0, min: 0 }; }
  }

  function focusView() {
    const v = focusTimer.view(Date.now());
    return { ...v, cfg: { ...ctx.S.focus }, today: focusToday() };
  }

  function focusCtl(action: string) {
    const now = Date.now();
    if (action === 'start') focusTimer.start(now);
    else if (action === 'pause') focusTimer.pause(now);
    else if (action === 'reset') focusTimer.reset();
    const v = focusView();
    win.sendAll('focus', v);
    publish(true);
    win.refreshMenu();
    return v;
  }

  function bubbleLabelForState(st: string) {
    const map: Record<string, string> = {
      SLEEP: t('b.SLEEP'), DOWNLOAD: t('b.DOWNLOAD'), UPLOAD: t('b.UPLOAD'),
      TIRED: t('b.TIRED'), HOT: t('b.HOT'), SWEAT: t('b.SWEAT'), WARNING: t('b.WARNING'),
      HAPPY: '', IDLE: ''
    };
    return map[st] || '';
  }

  function publish(force: boolean) {
    const fv = focusTimer.view(Date.now());
    const fMode = fv.running ? (fv.phase === 'focus' ? 'focus' : fv.phase === 'break' ? 'break' : null) : null;
    const noInet = ctx.S.privacy.net && ctx.S.privacy.probe && M.online && (probeSt.value === 'fail' || probeSt.value === 'portal');
    const label = Date.now() < remindUntil && !ctx.R.paused
      ? remindLabel
      : ctx.R.paused ? t('b.paused')
      : (ctx.S.privacy.net && !M.online) ? t('b.offline')
      : noInet ? (probeSt.value === 'portal' ? t('b.portal') : t('b.noInet'))
      : fMode === 'focus' ? t('b.focus', { min: Math.max(1, Math.ceil((fv.endsAt ? Math.max(0, fv.endsAt - Date.now()) : fv.remainMs) / 60000)) })
      : fMode === 'break' ? t('b.break', { min: Math.max(1, Math.ceil((fv.endsAt ? Math.max(0, fv.endsAt - Date.now()) : fv.remainMs) / 60000)) })
      : bubbleLabelForState(M.state);
    const p = {
      state: M.state, label, paused: ctx.R.paused, dnd: ctx.R.dnd,
      online: ctx.S.privacy.net ? M.online : null,
      internet: ctx.S.privacy.net && ctx.S.privacy.probe ? probeSt.value : null,
      focus: fMode
    };
    const key = JSON.stringify(p);
    if (!force && key === lastPub) return;
    lastPub = key;
    lastP = p;
    win.sendAll('pstate', p);
  }

  function checkQuota() {
    if (!(ctx.S.quota.gb > 0) || !ctx.S.privacy.net) return;
    const m = db.month(), key = localDay(Date.now()).slice(0, 7);
    if (ctx.S.quota.month !== key) { ctx.S.quota.month = key; ctx.S.quota.notified = 0; ctx.save('quota'); }
    const step = quotaStep(m.rx + m.tx, ctx.S.quota.gb, ctx.S.quota.notified);
    if (!step) return;
    ctx.S.quota.notified = step;
    ctx.save('quota');
    const title = step >= 100 ? t('n.quota100') : t('n.quota80');
    win.notify(title, t('n.quota.b', { used: ((m.rx + m.tx) / 1073741824).toFixed(1), gb: ctx.S.quota.gb }));
    try { db.addWarning(step >= 100 ? 'warn' : 'info', title, ''); } catch (_) {}
    remindLabel = step >= 100 ? t('b.quota100') : t('b.quota80');
    remindUntil = Date.now() + 60e3;
    publish(true);
  }

  async function doTrim(auto: boolean, mode: memtrim.TrimMode = auto ? 'threshold' : 'manual') {
    if (autoTrimBusy || memtrim.isBusy()) return { ok: false, error: t('mt.busy'), trimmed: 0, before: 0, after: 0, freed: 0, ms: 0, mode };
    autoTrimBusy = true;
    try {
      const r = await memtrim.trim(getSelfPids(), { mode, exclude: ctx.S.memTrim.exclude || [] });
      lastTrimAt = Date.now();
      const entry = { ...r, at: lastTrimAt, auto, mode };
      ctx.S.lastTrim = entry;
      ctx.save('lastTrim');
      try { db.addTrimRun(entry); } catch (_) {}
      const mb = (x: number) => (x / 1048576).toFixed(0);
      ctx.log(`运行内存清理（${mode}）：处理 ${r.trimmed} 个程序，可用内存变化 ${r.freed >= 0 ? '+' : '-'}${mb(Math.abs(r.freed || 0))}MB${r.error ? ' 错误=' + r.error : ''}`);
      if (auto && r.ok) {
        win.notify(t('n.trim.t'), t('n.trim.b', { after: ((r.after / os.totalmem()) * 100).toFixed(0), before: ((r.before / os.totalmem()) * 100).toFixed(0) }));
      }
      return entry;
    } finally {
      autoTrimBusy = false;
    }
  }

  function generateWeekly(force = false) {
    const now = Date.now();
    if (!force && !weeklyMod.shouldGenerate(now, ctx.S.weekly.last, ctx.S.weekly.on)) return null;
    const range = weeklyMod.lastWeekRange(now);
    const days = db.dailyRange(range.fromDay, range.toDay);
    const health = db.healthRange(range.start, range.end);
    const rawCounters = db.counters(range.fromDay, range.toDay);
    // 计数键是 focus_n / focus_min，buildSummary 要的是 focus / focusMin
    const counters = { ...rawCounters, focus: rawCounters['focus_n'] || 0, focusMin: rawCounters['focus_min'] || 0 };
    const cpuPeak = db.cpuPeak(range.start, range.end);
    const summary = weeklyMod.buildSummary({ range, days, health, counters, cpuPeak }, now);
    try { db.saveWeekly(summary.week, summary); } catch (_) {}
    if (!force) {
      ctx.S.weekly.last = summary.week;
      ctx.save('weekly');
      if (!summary.empty) {
        win.notify(t('n.week.t'), t('n.week.b', { from: summary.from, to: summary.to, gb: (summary.traffic.total / 1073741824).toFixed(1), focus: summary.focus.sessions }));
      }
    }
    return summary;
  }

  function setRuntime(p: any) {
    if (typeof p.paused === 'boolean') { ctx.R.paused = p.paused; fsm.reset(Date.now()); }
    if (typeof p.dnd === 'boolean') { ctx.R.dnd = p.dnd; fsm.setMuted(mutedList()); }
    const pet = win.getPet();
    if (typeof p.passthrough === 'boolean' && pet) { ctx.R.passthrough = p.passthrough; pet.setIgnoreMouseEvents(ctx.R.passthrough, { forward: true }); }
    win.sendAll('runtime', { ...ctx.R });
    publish(true);
    win.refreshMenu();
  }

  function onPrivacyChanged() {
    if (!ctx.S.privacy.conn) seen.clear();
    if (!ctx.S.privacy.probe) probeSt.reset();
    if (ctx.S.privacy.fullscreenHide) fullscreen.start((hidden) => { ctx.R.fsHidden = hidden; win.syncVisibility(); });
    else { fullscreen.stop(); ctx.R.fsHidden = false; win.syncVisibility(); }
    fsm.reset(Date.now());
    publish(true);
  }

  function getUnlockedAchKeys() {
    const s = db.stats(), MB = 1048576, GB = 1073741824;
    const focusAll = db.counterTotal('focus_n');
    const out: string[] = [];
    if (s.peakRx >= 10 * MB) out.push('speed10');
    if (s.peakRx >= 100 * MB) out.push('speed100');
    if (s.total >= 10 * GB) out.push('gb10');
    if (s.total >= 100 * GB) out.push('gb100');
    if (s.daysUsed >= 7) out.push('week');
    if (focusAll >= 5) out.push('focus5');
    return out;
  }

  function applyPatch(p: any) {
    p = p && typeof p === 'object' ? p : {};
    if (p.privacy && typeof p.privacy === 'object') {
      for (const k of Object.keys(ctx.DEFAULTS.privacy)) if (typeof p.privacy[k] === 'boolean') ctx.S.privacy[k] = p.privacy[k];
      if (!ctx.SAFE) ctx.save('privacy');
      onPrivacyChanged();
    }
    if (typeof p.compact === 'boolean') {
      ctx.S.compact = p.compact;
      win.resizePet();
      ctx.save('compact');
      win.sendAll('settings', { pet: ctx.S.pet, compact: ctx.S.compact });
    }
    if (typeof p.autostart === 'boolean') app.setLoginItemSettings({ openAtLogin: p.autostart });
    if (typeof p.alwaysOnTop === 'boolean') {
      ctx.S.alwaysOnTop = p.alwaysOnTop;
      const pet = win.getPet();
      if (pet) pet.setAlwaysOnTop(p.alwaysOnTop, 'screen-saver');
      ctx.save('alwaysOnTop');
    }
    if ([80, 85, 90, 95].includes(p.memAlert)) { ctx.S.memAlert = p.memAlert; ctx.save('memAlert'); }
    if ([7, 30, 90].includes(p.retentionDays)) { ctx.S.retentionDays = p.retentionDays; try { db.prune(ctx.S.retentionDays); } catch (_) {} ctx.save('retentionDays'); }
    if (typeof p.pet === 'string' && PETS.some((x) => x.id === p.pet)) {
      ctx.S.pet = p.pet;
      win.sendAll('settings', { pet: ctx.S.pet });
      ctx.save('pet');
    }
    if (p.look && typeof p.look === 'object') {
      const xp = Math.floor(ctx.S.growth.xp), level = Math.floor(Math.sqrt(xp / 30)) + 1;
      ctx.S.look = sanitizeLook({ ...ctx.S.look, ...p.look }, level, getUnlockedAchKeys());
      ctx.save('look');
      win.sendAll('settings', { look: ctx.S.look });
    }
    if (typeof p.language === 'string' && LANG_SETTINGS.includes(p.language)) {
      ctx.S.language = p.language;
      ctx.save('language');
      const lang = ctx.syncLanguage();
      win.sendAll('settings', { lang });
      publish(true);
    }
    if ('hotkey' in p) {
      const hk = normalizeHotkey(p.hotkey);
      if (hk !== null) { ctx.S.hotkey = hk; ctx.save('hotkey'); ctx.applyHotkeys(); }
    }
    if ('procHotkey' in p) {
      const hk = normalizeProcHotkey(p.procHotkey);
      if (hk !== null) { ctx.S.procHotkey = hk; ctx.save('procHotkey'); ctx.applyHotkeys(); }
    }
    if (p.speedAlert && typeof p.speedAlert === 'object') {
      ctx.S.speedAlert = speedalert.sanitizeSpeedAlert(ctx.S.speedAlert, p.speedAlert);
      spAlert.reset();
      ctx.save('speedAlert');
    }
    if (p.focus && typeof p.focus === 'object') {
      ctx.S.focus = focusMod.sanitizeFocus(ctx.S.focus, p.focus);
      focusTimer.setCfg(ctx.S.focus);
      ctx.save('focus');
      win.sendAll('focus', focusView());
    }
    if (p.weekly && typeof p.weekly === 'object' && typeof p.weekly.on === 'boolean') {
      ctx.S.weekly.on = p.weekly.on;
      ctx.save('weekly');
    }
    if (p.diskAuto && typeof p.diskAuto === 'object' && typeof p.diskAuto.on === 'boolean' && !ctx.SAFE) {
      ctx.S.diskAuto.on = p.diskAuto.on;
      ctx.save('diskAuto');
    }
    if (p.defSched && typeof p.defSched === 'object' && typeof p.defSched.on === 'boolean' && !ctx.SAFE) {
      ctx.S.defSched.on = p.defSched.on;
      ctx.save('defSched');
    }
    if (p.power && typeof p.power === 'object') {
      ctx.S.power = powerMod.sanitizePower(ctx.S.power, p.power);
      if (ctx.SAFE) { ctx.S.power.guard = false; ctx.S.power.saver = false; }
      ctx.save('power');
    }
    if (typeof p.welcomed === 'boolean') { ctx.S.welcomed = p.welcomed; ctx.save('welcomed'); }
    if (p.quota && typeof p.quota === 'object') {
      const g = Number(p.quota.gb);
      if (Number.isFinite(g) && g >= 0 && g <= 100000) { ctx.S.quota.gb = Math.round(g); ctx.S.quota.notified = 0; ctx.save('quota'); checkQuota(); }
    }
    if (p.remind && typeof p.remind === 'object') {
      if ([0, 30, 45, 60, 90, 120].includes(p.remind.sit)) ctx.S.remind.sit = p.remind.sit;
      if ([0, 30, 45, 60, 90, 120].includes(p.remind.water)) ctx.S.remind.water = p.remind.water;
      reminder.reset();
      ctx.save('remind');
    }
    if (p.newProc && typeof p.newProc.on === 'boolean') {
      ctx.S.newProc.on = p.newProc.on;
      if (ctx.S.newProc.on) { ctx.S.newProc.learnUntil = Date.now() + 24 * 3600e3; ctx.S.newProc.known = []; npw = null; }
      ctx.save('newProc');
    }
    if (p.memTrim && typeof p.memTrim === 'object') {
      if (typeof p.memTrim.auto === 'boolean' && !ctx.SAFE) { ctx.S.memTrim.auto = p.memTrim.auto; trimTrig.reset(); }
      if ([80, 85, 90, 95].includes(p.memTrim.threshold)) ctx.S.memTrim.threshold = p.memTrim.threshold;
      if (memtrim.SCHED_CHOICES.includes(p.memTrim.sched) && !ctx.SAFE) ctx.S.memTrim.sched = p.memTrim.sched;
      if (Array.isArray(p.memTrim.exclude)) ctx.S.memTrim.exclude = memtrim.normalizeExclude(p.memTrim.exclude);
      ctx.save('memTrim');
    }
    if (p.anim && typeof p.anim === 'object') {
      for (const k of Object.keys(ctx.DEFAULTS.anim)) if (typeof p.anim[k] === 'boolean') ctx.S.anim[k] = p.anim[k];
      fsm.setMuted(mutedList());
      ctx.save('anim');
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
  const netEvent = (up: boolean) => {
    const title = up ? t('n.netUp') : t('n.netDown');
    win.notify(title, up ? t('n.netUp.b') : t('n.netDown.b'));
    try { db.addWarning('info', title, ''); } catch (_) {}
  };
  const inetEvent = (r: string) => {
    const title = r === 'ok' ? t('n.inetOk') : r === 'portal' ? t('n.inetPortal') : t('n.inetFail');
    const body = r === 'ok' ? t('n.inetOk.b') : r === 'portal' ? t('n.inetPortal.b') : t('n.inetFail.b');
    win.notify(title, body);
    try { db.addWarning('info', title, ''); } catch (_) {}
  };

  async function runAutoPower(now: number) {
    if (ctx.SAFE) return;
    if (ctx.S.power.guard && M.temp != null) {
      const act = thermalGuard.update(now, M.temp, ctx.S.power.threshold, true);
      if (act === 'apply') {
        const st = await powerMod.status();
        if (st.ok && !ctx.S.powerBackup) {
          ctx.S.powerBackup = { at: now, scheme: st.active, max: st.max, cool: st.cool };
          ctx.save('powerBackup');
        }
        const r = await powerMod.applyCooling(ctx.S.power.coolMax, st);
        if (r.ok) {
          ctx.powerAuto.cooling = true;
          win.notify(t('n.cool.t'), t('n.cool.b', { th: ctx.S.power.threshold, pct: ctx.S.power.coolMax }));
        }
      } else if (act === 'restore' && ctx.powerAuto.cooling && ctx.S.powerBackup) {
        const st = await powerMod.status();
        const r = await powerMod.restore(ctx.S.powerBackup, st.plans);
        if (r.ok) {
          ctx.powerAuto.cooling = false;
          win.notify(t('n.coolEnd.t'), '');
        }
      }
    }
    if (ctx.S.power.saver && M.batteryPct != null) {
      const act = batGuard.update(M.onBattery, M.batteryPct, ctx.S.power.saverPct, true);
      if (act === 'apply') {
        const st = await powerMod.status();
        const saverPlan = st.plans.find((x) => x.kind === 'saver');
        if (st.ok && saverPlan && !saverPlan.active) {
          if (!ctx.S.powerBackup) { ctx.S.powerBackup = { at: now, scheme: st.active, max: st.max, cool: st.cool }; ctx.save('powerBackup'); }
          const r = await powerMod.setPlan(saverPlan.guid, st.plans);
          if (r.ok) { ctx.powerAuto.saver = true; win.notify(t('n.saver.t'), t('n.saver.b', { pct: M.batteryPct })); }
        }
      } else if (act === 'restore' && ctx.powerAuto.saver && ctx.S.powerBackup) {
        const st = await powerMod.status();
        const r = await powerMod.restore(ctx.S.powerBackup, st.plans);
        if (r.ok) ctx.powerAuto.saver = false;
      }
    }
  }

  async function runIdleMaintenance(now: number, idleSec: number) {
    if (ctx.SAFE || ctx.R.paused || ctx.R.fsHidden) return;
    // 1. 定期运行内存整理
    if (ctx.S.memTrim.sched > 0 && memtrim.scheduleEligible({
      now, schedMin: ctx.S.memTrim.sched, lastAt: lastTrimAt,
      idleSec, busy: autoTrimBusy || memtrim.isBusy(), fullscreen: ctx.R.fsHidden, safe: ctx.SAFE
    })) {
      doTrim(true, 'scheduled').catch(() => {});
    }
    // 2. 每周空闲磁盘优化
    if (ctx.S.diskAuto.on && !autoDiskBusy && idleTaskEligible({
      now, enabled: true, safe: ctx.SAFE, lastSuccess: ctx.S.diskAuto.last, lastTry: ctx.S.diskAuto.lastTry,
      intervalMs: WEEK_MS, idleSec, onBattery: M.onBattery, fullscreen: ctx.R.fsHidden, busy: diskopt.state().running
    })) {
      autoDiskBusy = true;
      ctx.S.diskAuto.lastTry = now;
      ctx.save('diskAuto');
      try {
        const rep = await diskopt.analyze();
        if (rep.ok && rep.admin) {
          let okAll = true;
          for (const v of rep.vols) {
            if (v.action === 'skip') continue;
            const r = await diskopt.optimize(v.letter, v.media, { admin: rep.admin, onBattery: M.onBattery, auto: true });
            if (!r.ok) okAll = false;
          }
          if (okAll) {
            ctx.S.diskAuto.last = Date.now();
            ctx.save('diskAuto');
            win.notify(t('n.disk.t'), t('n.diskDone', { l: 'ALL' }));
          } else {
            win.notify(t('n.disk.t'), t('n.diskFail', { l: 'ALL' }));
          }
        }
      } catch (_) {} finally { autoDiskBusy = false; }
    }
    // 3. 每周空闲 Defender 快速扫描
    if (ctx.S.defSched.on && !autoDefBusy && idleTaskEligible({
      now, enabled: true, safe: ctx.SAFE, lastSuccess: ctx.S.defSched.last, lastTry: ctx.S.defSched.lastTry,
      intervalMs: WEEK_MS, idleSec, onBattery: M.onBattery, fullscreen: ctx.R.fsHidden, busy: defender.machine.state().state === 'running'
    })) {
      autoDefBusy = true;
      ctx.S.defSched.lastTry = now;
      ctx.save('defSched');
      try {
        const st = await defender.readStatus();
        if (st.ok && !st.thirdActive) {
          defender.startScan('quick', '', (ok) => {
            autoDefBusy = false;
            if (ok) { ctx.S.defSched.last = Date.now(); ctx.save('defSched'); }
          });
        } else {
          autoDefBusy = false;
        }
      } catch (_) { autoDefBusy = false; }
    }
  }

  async function tick() {
    tickN++;
    const now = Date.now();

    // 番茄钟每秒推进
    const fEv = focusTimer.tick(now);
    if (fEv) {
      if (fEv.type === 'focusDone') {
        try { db.bump('focus_n', 1, now); db.bump('focus_min', fEv.minutes || ctx.S.focus.focusMin, now); } catch (_) {}
        win.notify(t('n.focusDone.t'), t('n.focusDone.b', { min: fEv.minutes || ctx.S.focus.focusMin, rest: ctx.S.focus.breakMin }));
        remindLabel = t('b.focusDone');
        remindUntil = now + 15e3;
      } else if (fEv.type === 'breakDone') {
        win.notify(t('n.breakDone.t'), t('n.breakDone.b'));
        remindLabel = t('b.breakDone');
        remindUntil = now + 15e3;
      }
      win.sendAll('focus', focusView());
      publish(true);
      win.refreshMenu();
    }

    if (!ctx.R.paused) {
      if (ctx.S.privacy.net) {
        try {
          const n = await readNet();
          const dt = sampleSeconds(now, lastNetAt);
          lastNetAt = now;
          if (skip > 0) { skip--; M.rx = 0; M.tx = 0; }
          else {
            M.rx = n.rx;
            M.tx = n.tx;
            db.addTraffic(n.rx * dt, n.tx * dt, n.rx);
            minBytes += (n.rx + n.tx) * dt;
          }
        } catch (_) { M.rx = 0; M.tx = 0; }

        const o = hasIPv4();
        if (o === M.online) { offN = onN = 0; }
        else if (o) { if (++onN >= 2) { M.online = true; onN = 0; netEvent(true); } }
        else if (++offN >= 2) { M.online = false; offN = 0; netEvent(false); }

        if (!M.online) { M.rx = 0; M.tx = 0; probeSt.reset(); spAlert.reset(); }
        else {
          if (ctx.S.privacy.probe && !probing && (tickN % 30 === 1 || (probeSt.value === null && tickN % 5 === 1))) {
            probing = true;
            probeOnce().then((r) => {
              const prev = probeSt.value;
              if (probeSt.push(r)) { if (prev !== null || r !== 'ok') inetEvent(r); publish(true); }
            }).finally(() => { probing = false; });
          }
          // 网速异常提醒
          if (ctx.S.speedAlert.on) {
            const muted = ctx.R.dnd || ctx.R.fsHidden || ctx.R.userHidden;
            for (const ev of spAlert.update(now, M.rx, ctx.S.speedAlert, muted)) {
              const isSlow = ev === 'low';
              const title = isSlow ? t('n.slow.t') : t('n.fast.t');
              const body = isSlow ? t('n.slow.b', { sec: ctx.S.speedAlert.lowSec, kb: ctx.S.speedAlert.lowKB }) : t('n.fast.b', { sec: ctx.S.speedAlert.highSec, mb: fmt(M.rx || 0) });
              win.notify(title, body);
              try { db.addWarning('info', title, body); } catch (_) {}
              remindLabel = isSlow ? t('b.slow') : t('b.fast');
              remindUntil = now + 20e3;
              publish(true);
            }
          }
        }
      } else { M.rx = M.tx = null; }

      if (ctx.S.privacy.hw && tickN % 3 === 0) {
        try {
          M.cpu = (await ctx.si.currentLoad()).currentLoad;
          M.memTotal = os.totalmem();
          M.memUsed = M.memTotal - os.freemem();
          M.memPct = (M.memUsed / M.memTotal) * 100;
          if (now - lastTemp > 20000) {
            lastTemp = now;
            try { const tm = await ctx.si.cpuTemperature(); M.temp = tm && tm.main > 0 ? tm.main : null; } catch (_) {}
          }
          if (now - lastBatCheck > 30000) {
            lastBatCheck = now;
            try {
              const b = await ctx.si.battery();
              if (b && b.hasBattery) { M.onBattery = !b.isCharging; M.batteryPct = b.percent; }
              else { M.onBattery = false; M.batteryPct = null; }
            } catch (_) {}
          }
          const smp = { cpu: M.cpu, used: M.memUsed, total: M.memTotal, pct: M.memPct, temp: M.temp };
          win.sendDash('sample', smp);
          win.sendPanel('sample', smp);
          if (now - lastHw > 60000) { lastHw = now; try { db.addHardware(now, M.cpu, M.memPct, M.temp); } catch (_) {} }
          if (ctx.S.memTrim.auto && trimTrig.update(now, M.memPct, ctx.S.memTrim.threshold)) doTrim(true, 'threshold').catch(() => {});
          if (M.memPct >= ctx.S.memAlert && now - lastMemNotify > 10 * 60e3) {
            lastMemNotify = now;
            win.notify(t('n.mem.t'), t('n.mem.b', { pct: M.memPct.toFixed(0) }));
          }
          if (tickN % 15 === 0) runAutoPower(now).catch(() => {});
        } catch (_) {}
      } else if (!ctx.S.privacy.hw) { M.cpu = M.memPct = M.temp = null; }
    }

    const input = ctx.R.paused
      ? { rx: null, tx: null, cpu: null, memPct: null, temp: null, memAlert: ctx.S.memAlert, warning: false }
      : { rx: M.rx, tx: M.tx, cpu: M.cpu, memPct: M.memPct, temp: M.temp, memAlert: ctx.S.memAlert, warning: M.healthBad };
    M.state = fsm.update(now, input);
    publish(false);

    if (ctx.S.privacy.net && !ctx.R.paused) {
      win.sendAll('speed', { rx: M.rx, tx: M.tx, online: M.online });
      win.setTrayTip(`NetPet\n↓ ${fmt(M.rx)}\n↑ ${fmt(M.tx)}`);
    } else {
      win.sendAll('speed', { rx: null, tx: null, online: null });
      win.setTrayTip(ctx.R.paused ? t('tray.pausedTip') : 'NetPet');
    }

    ctx.maybeClearFlag(tickN);
    if (tickN % 60 === 0) {
      try { db.flush(); } catch (_) {}
      try { checkQuota(); } catch (_) {}
      let idle = 0;
      try { idle = powerMonitor.getSystemIdleTime(); } catch (_) {}
      runIdleMaintenance(now, idle).catch(() => {});
    }

    if (tickN % 30 === 0 && (ctx.S.remind.sit > 0 || ctx.S.remind.water > 0)) {
      reminder.sitMin = ctx.S.remind.sit;
      reminder.waterMin = ctx.S.remind.water;
      let idle = 0;
      try { idle = powerMonitor.getSystemIdleTime(); } catch (_) {}
      const focusActive = focusTimer.view(now).phase === 'focus' && focusTimer.view(now).running;
      for (const k of reminder.tick(now, idle, ctx.R.dnd || ctx.R.paused || ctx.R.fsHidden || ctx.R.userHidden)) {
        if (k === 'sit' && focusActive) continue;
        const title = k === 'sit' ? t('rm.sit.t') : t('rm.water.t');
        const body = k === 'sit' ? t('rm.sit.b') : t('rm.water.b');
        remindLabel = title;
        remindUntil = now + 20e3;
        publish(true);
        try { db.bump('remind', 1, now); } catch (_) {}
        try { if (Notification.isSupported()) new Notification({ title, body, silent: true }).show(); } catch (_) {}
      }
    }

    if (remindUntil && now >= remindUntil) { remindUntil = 0; publish(true); }
    if (tickN % 3600 === 0) {
      try { db.prune(ctx.S.retentionDays); } catch (_) {}
      try { generateWeekly(false); } catch (_) {}
    }
    if (tickN % 60 === 0 && !ctx.R.paused && (ctx.S.privacy.net || ctx.S.privacy.hw)) {
      ctx.S.growth.xp += 1 + (minBytes / 1e9) * 5;
      minBytes = 0;
      if (tickN % 300 === 0) ctx.save('growth');
    }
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
        seen.set(key, now);
        if (isNew) fresh.push(c);
      }
      const rows = await Promise.all(fresh.map(async (c) => ({ t: now, proc: c.process || `PID ${c.pid}`, pid: c.pid, ip: c.peerAddress, port: Number(c.peerPort), host: await resolveHost(c.peerAddress), proto: c.protocol, note: noteFor(c) })));
      db.addConnections(rows);
      if (ctx.S.newProc.on && rows.length) {
        if (!npw) npw = new NewProcWatcher(ctx.S.newProc.known, ctx.S.newProc.learnUntil);
        const before = npw.known.size;
        for (const p of npw.see(now, rows.map((r) => r.proc))) {
          const r = rows.find((x) => x.proc === p)!;
          win.notify(t('n.newProc.t'), t('n.newProc.b', { p, host: r.host || r.ip, port: r.port }));
          try { db.addWarning('info', t('w.newProc', { p }), `${r.ip}:${r.port}`); } catch (_) {}
        }
        if (npw.known.size !== before) { ctx.S.newProc.known = npw.list(); ctx.save('newProc'); }
      }
      for (const [k, tm] of seen) if (now - tm > 10 * 60e3) seen.delete(k);
    } catch (_) {}
  }

  let healthRunning: Promise<any> | null = null;
  async function runHealth() {
    if (healthRunning) return healthRunning;
    healthRunning = (async () => {
      const rep = await security.run(ctx.si, { memPct: M.memPct, cpu: M.cpu, baseline: (k: string) => ctx.S.baselines[k], setBaseline: (k: string, v: any) => { ctx.S.baselines[k] = v; } });
      ctx.save('baselines');
      try { db.addHealth(rep); for (const i of rep.items) if (i.status === 'bad' || i.status === 'warn') db.addWarning(i.status, i.title, i.detail); } catch (_) {}
      const wasBad = M.healthBad;
      M.healthBad = rep.items.some((i) => i.status === 'bad');
      if (M.healthBad && !wasBad) win.notify(t('n.health.t'), t('n.health.b'));
      publish(true);
      return rep;
    })().finally(() => { healthRunning = null; });
    return healthRunning;
  }

  function start() {
    fsm.setMuted(mutedList());
    onPrivacyChanged();
    if (process.platform === 'win32') netmon.ensure();
    loop();
    connTimer = setInterval(connTick, 5000);
    watchTimer = setInterval(() => win.ensurePetVisible(), 10000);
    healthTimer = setInterval(() => { if (ctx.S.privacy.health && !ctx.R.paused) runHealth().catch(() => {}); }, 6 * 3600e3);
    setTimeout(() => { if (ctx.S.privacy.health) runHealth().catch(() => {}); }, 8000);
    setTimeout(() => { try { generateWeekly(false); } catch (_) {} }, 12000);
  }

  function stop() {
    clearTimeout(timer);
    clearInterval(connTimer);
    clearInterval(watchTimer);
    clearInterval(healthTimer);
  }

  function onResume() {
    skip = 2;
    lastNetAt = Date.now();
    spAlert.reset();
    fsm.reset(Date.now());
  }

  ctx.publish = publish;
  ctx.doTrim = doTrim;
  ctx.setRuntime = setRuntime;
  ctx.applyPatch = applyPatch;
  ctx.focusView = focusView;
  ctx.focusCtl = focusCtl;
  ctx.getUnlockedAchKeys = getUnlockedAchKeys;

  return {
    M, start, stop, onResume, publish, doTrim, setRuntime, applyPatch, runHealth,
    focusView, focusCtl, generateWeekly, getUnlockedAchKeys,
    getLastP: () => lastP,
    getTickN: () => tickN,
    clearSeen: () => seen.clear()
  };
}
