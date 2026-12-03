import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BarChart, Chart, ErrorBox, Loading, NAME, Off, Toggle, dt, errMsg, fmt, inv, sz, useLoad } from './common';
import {
  Defender, Disk, Drivers, FocusMini, FocusPage, HwHistoryCard,
  MemPage, PowerPage, ProcMgr, SpeedAlertCard, Wardrobe, WeekPage
} from './pages15';
import { thumbnails } from '../pets3d';
import { PETS } from '../../shared/petlist';
import { HOTKEYS, PROC_HOTKEYS } from '../../shared/hotkey';
import { setLang, t } from '../../shared/i18n';
import type {
  HealthReport, JunkClean, JunkScan, PState, PetStatus,
  Runtime, Sample, SettingsView, Speed, StartupItem, TrafficReport
} from '../../shared/types';

type Go = (tab: string) => void;
type ToastKind = 'info' | 'ok' | 'err';
type ToastFn = (msg: string, kind?: ToastKind) => void;

interface NavGroup {
  groupKey: string;
  items: { id: string; key: string; icon: string }[];
}

const NAV_GROUPS: NavGroup[] = [
  {
    groupKey: 'nav.g.monitor',
    items: [
      { id: 'ov', key: 'tab.ov', icon: '📊' },
      { id: 'net', key: 'tab.net', icon: '🌐' },
      { id: 'pm', key: 'tab.pm', icon: '⚡' },
      { id: 'mem', key: 'tab.mem', icon: '🧠' }
    ]
  },
  {
    groupKey: 'nav.g.system',
    items: [
      { id: 'hl', key: 'tab.hl', icon: '🛡️' },
      { id: 'av', key: 'tab.av', icon: '🦠' },
      { id: 'clean', key: 'tab.clean', icon: '🧹' },
      { id: 'disk', key: 'tab.disk', icon: '💽' },
      { id: 'boot', key: 'tab.boot', icon: '🚀' },
      { id: 'drv', key: 'tab.drv', icon: '🧩' },
      { id: 'upd', key: 'tab.upd', icon: '🔄' },
      { id: 'power', key: 'tab.power', icon: '🌡️' }
    ]
  },
  {
    groupKey: 'nav.g.tools',
    items: [
      { id: 'vpn', key: 'tab.vpn', icon: '🔒' },
      { id: 'focus', key: 'tab.focus', icon: '🍅' },
      { id: 'week', key: 'tab.week', icon: '📅' }
    ]
  },
  {
    groupKey: 'nav.g.prefs',
    items: [
      { id: 'pt', key: 'tab.pt', icon: '🐾' },
      { id: 'pri', key: 'tab.pri', icon: '🔐' },
      { id: 'set', key: 'tab.set', icon: '⚙️' }
    ]
  }
];

const ALL_TABS = NAV_GROUPS.flatMap((g) => g.items);

export function App() {
  const [tab, setTab] = useState('ov');
  const [cfg, setCfg] = useState<SettingsView | null>(null);
  const [rt, setRt] = useState<Runtime>({ paused: false, dnd: false, passthrough: false });
  const [ps, setPs] = useState<PState | null>(null);
  const [locked, setLocked] = useState<boolean | null>(null);
  const [sp, setSp] = useState<Speed>({ rx: null, tx: null });
  const [sm, setSm] = useState<Sample | null>(null);
  const [h, setH] = useState<{ rx: number[]; tx: number[] }>({ rx: Array(60).fill(0), tx: Array(60).fill(0) });
  const [, setLangTick] = useState(0);
  const [cmdOpen, setCmdOpen] = useState(false);
  const [toasts, setToasts] = useState<{ id: number; msg: string; kind: ToastKind }[]>([]);
  const toastId = useRef(1);

  const toast: ToastFn = useCallback((msg, kind = 'info') => {
    const id = toastId.current++;
    setToasts((o) => [...o.slice(-3), { id, msg, kind }]);
    setTimeout(() => setToasts((o) => o.filter((x) => x.id !== id)), 4200);
  }, []);

  const reloadCfg = useCallback(() => {
    inv<SettingsView>('get-settings').then((s) => {
      if (s && s.lang) { setLang(s.lang); setLangTick((x) => x + 1); }
      setCfg(s);
    }).catch(() => {});
  }, []);

  useEffect(() => {
    const api = window.netpet;
    const offs = [
      api.on('goto', (tId) => setTab(tId)),
      api.on('runtime', (r) => setRt((o) => ({ ...o, ...r }))),
      api.on('pstate', setPs),
      api.on('sample', setSm),
      api.on('speed', (s) => {
        setSp(s);
        setH((o) => ({ rx: [...o.rx.slice(1), s.rx || 0], tx: [...o.tx.slice(1), s.tx || 0] }));
      }),
      api.on('settings', (s) => {
        if (s && s.lang) { setLang(s.lang); setLangTick((x) => x + 1); }
        reloadCfg();
      })
    ];
    inv<string>('get-lang').then((l) => { setLang(l); setLangTick((x) => x + 1); }).catch(() => {});
    inv<boolean>('lock-status').then(setLocked).catch(() => setLocked(false));
    inv('get-pstate').then((p) => p && setPs(p)).catch(() => {});
    return () => { offs.forEach((fn) => fn()); };
  }, [reloadCfg]);

  useEffect(() => {
    if (locked === false) {
      reloadCfg();
      inv<Runtime>('get-runtime').then((r) => setRt((o) => ({ ...o, ...r }))).catch(() => {});
    }
  }, [locked, reloadCfg]);

  // Ctrl+K 全局命令面板快捷键
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCmdOpen((v) => !v);
      } else if (e.key === 'Escape') {
        setCmdOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  if (locked === null) return null;
  if (locked) return <Lock onOk={() => setLocked(false)} />;

  const go: Go = (next) => { setTab(next); setCmdOpen(false); };
  const activeTab = ALL_TABS.find((x) => x.id === tab) || ALL_TABS[0];
  const petStatusText = ps
    ? (ps.paused ? t('pn.paused') : NAME[ps.state] || ps.state)
      + (ps.online === false ? t('st.offlineSuffix') : ps.internet === 'fail' ? t('st.noInetSuffix') : ps.internet === 'portal' ? t('st.portalSuffix') : '')
    : t('st.IDLE');

  return (
    <div className="app-shell">
      <aside className="sidebar" aria-label={t('ui.tabs')}>
        <div className="brand">
          <div className="brand-left">
            <div className="brand-logo" aria-hidden="true">N</div>
            <h1>NetPet</h1>
          </div>
          {cfg?.version ? <span className="ver-pill">v{cfg.version}</span> : null}
        </div>
        <button className="cmd-trigger" onClick={() => setCmdOpen(true)}>
          <span>🔍 {t('cmd.btn')}</span>
          <kbd>Ctrl+K</kbd>
        </button>
        <nav>
          {NAV_GROUPS.map((g) => (
            <div className="nav-group" key={g.groupKey}>
              <div className="nav-group-label">{t(g.groupKey)}</div>
              {g.items.map((it) => (
                <button
                  key={it.id}
                  className={'nav-item' + (tab === it.id ? ' on' : '')}
                  aria-current={tab === it.id ? 'page' : undefined}
                  onClick={() => setTab(it.id)}
                >
                  <span className="nav-ic" aria-hidden="true">{it.icon}</span>
                  <span>{t(it.key)}</span>
                </button>
              ))}
            </div>
          ))}
        </nav>
      </aside>

      <div className="workspace">
        <header className="topbar">
          <div className="topbar-title">
            <span aria-hidden="true">{activeTab.icon}</span>
            <span>{t(activeTab.key)}</span>
          </div>
          <div className="topbar-right">
            <div className="tele-strip" aria-label="Live telemetry">
              <span className="d">↓ {fmt(sp.rx)}</span>
              <span className="u">↑ {fmt(sp.tx)}</span>
              <span>CPU {sm ? sm.cpu.toFixed(0) + '%' : '—'}</span>
              <span>RAM {sm ? sm.pct.toFixed(0) + '%' : '—'}</span>
            </div>
            <span className={'chipb' + (rt.paused ? ' paused' : ps?.state === 'WARNING' ? ' warn' : '')}>
              <i className="sdot" aria-hidden="true" />
              {t('ui.petState', { s: petStatusText })}
            </span>
            <button className="act" onClick={() => inv('set-runtime', { paused: !rt.paused }).catch((e) => toast(errMsg(e), 'err'))}>
              {rt.paused ? t('ui.resume') : t('tray.pause')}
            </button>
            <button className={'act' + (rt.dnd ? ' pri' : '')} onClick={() => inv('set-runtime', { dnd: !rt.dnd }).catch((e) => toast(errMsg(e), 'err'))}>
              {rt.dnd ? t('ui.dndOff') : t('ui.dnd')}
            </button>
          </div>
        </header>

        <main>
          {cfg?.safe && (
            <div className="off" role="alert">
              <span>⚠ {t('ui.safe')}</span>
              <button className="act pri" onClick={() => inv('exit-safe').catch((e) => toast(errMsg(e), 'err'))}>{t('ui.exitSafe')}</button>
            </div>
          )}
          {cfg && !cfg.welcomed && tab === 'ov' && <WelcomeCard cfg={cfg} go={go} reload={reloadCfg} />}

          {tab === 'ov' && <Overview sp={sp} sm={sm} h={h} go={go} toast={toast} />}
          {tab === 'net' && <Network cfg={cfg} reload={reloadCfg} go={go} toast={toast} />}
          {tab === 'pm' && <ProcMgr go={go} />}
          {tab === 'mem' && <MemPage cfg={cfg} reload={reloadCfg} go={go} />}
          {tab === 'hl' && <Health go={go} toast={toast} />}
          {tab === 'av' && <Defender cfg={cfg} reload={reloadCfg} />}
          {tab === 'clean' && <Clean toast={toast} />}
          {tab === 'disk' && <Disk cfg={cfg} reload={reloadCfg} />}
          {tab === 'boot' && <Boot toast={toast} />}
          {tab === 'drv' && <Drivers />}
          {tab === 'upd' && <Upd toast={toast} />}
          {tab === 'power' && <PowerPage cfg={cfg} reload={reloadCfg} go={go} />}
          {tab === 'vpn' && <Vpn toast={toast} />}
          {tab === 'focus' && <FocusPage cfg={cfg} reload={reloadCfg} />}
          {tab === 'week' && <WeekPage cfg={cfg} reload={reloadCfg} />}
          {tab === 'pt' && <Pets cfg={cfg} reload={reloadCfg} toast={toast} />}
          {tab === 'pri' && <Privacy cfg={cfg} reload={reloadCfg} toast={toast} />}
          {tab === 'set' && <Settings cfg={cfg} rt={rt} reload={reloadCfg} toast={toast} />}
        </main>
      </div>

      {cmdOpen && (
        <CommandPalette
          cfg={cfg}
          rt={rt}
          go={go}
          close={() => setCmdOpen(false)}
          toast={toast}
          reloadCfg={reloadCfg}
        />
      )}

      <div className="toast-stack" aria-live="polite">
        {toasts.map((x) => <div key={x.id} className={'toast ' + x.kind}>{x.msg}</div>)}
      </div>
    </div>
  );
}

/* ---------------- 命令面板 (Ctrl+K) ---------------- */
function CommandPalette({ cfg, rt, go, close, toast, reloadCfg }: {
  cfg: SettingsView | null; rt: Runtime; go: Go; close: () => void; toast: ToastFn; reloadCfg: () => void;
}) {
  const [q, setQ] = useState('');
  const [idx, setIdx] = useState(0);

  const items = useMemo(() => {
    const pages = ALL_TABS.map((x) => ({
      id: 'tab-' + x.id,
      label: `${x.icon} ${t(x.key)}`,
      sub: x.id,
      run: () => go(x.id)
    }));
    const actions = [
      {
        id: 'act-trim',
        label: '🧹 ' + t('cmd.act.trim'),
        sub: 'Action',
        run: async () => {
          close();
          try {
            const r = await inv<any>('trim-mem');
            toast(r.ok ? t('trim.ok', { n: r.trimmed, v: sz(Math.max(0, r.freed || (r.before - r.after))) }) : t('trim.fail', { e: r.error || '' }), r.ok ? 'ok' : 'err');
          } catch (e) { toast(errMsg(e), 'err'); }
        }
      },
      {
        id: 'act-health',
        label: '🛡️ ' + t('cmd.act.health'),
        sub: 'Action',
        run: () => { go('hl'); }
      },
      {
        id: 'act-reset',
        label: '🐾 ' + t('cmd.act.resetPet'),
        sub: 'Action',
        run: async () => { close(); await inv('reset-pet').catch(() => {}); toast(t('tray.reset'), 'ok'); }
      },
      {
        id: 'act-pause',
        label: '⏯️ ' + t('cmd.act.pause'),
        sub: 'Action',
        run: async () => { close(); await inv('set-runtime', { paused: !rt.paused }).catch(() => {}); }
      },
      {
        id: 'act-dnd',
        label: '🌙 ' + t('cmd.act.dnd'),
        sub: 'Action',
        run: async () => { close(); await inv('set-runtime', { dnd: !rt.dnd }).catch(() => {}); }
      },
      {
        id: 'act-lang',
        label: '🌍 ' + t('cmd.act.lang'),
        sub: 'Action',
        run: async () => {
          close();
          const next = cfg?.lang === 'en' ? 'zh' : 'en';
          await inv('set-settings', { language: next }).catch(() => {});
          reloadCfg();
        }
      }
    ];
    const all = [...pages, ...actions];
    const k = q.trim().toLowerCase();
    return k ? all.filter((x) => x.label.toLowerCase().includes(k) || x.sub.toLowerCase().includes(k)) : all;
  }, [q, cfg, rt, go, close, toast, reloadCfg]);

  useEffect(() => { setIdx(0); }, [q]);

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setIdx((i) => Math.min(items.length - 1, i + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setIdx((i) => Math.max(0, i - 1)); }
    else if (e.key === 'Enter' && items[idx]) { e.preventDefault(); items[idx].run(); }
  };

  return (
    <div className="cmdk-mask" onClick={close}>
      <div className="cmdk" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label={t('cmd.btn')}>
        <input
          type="text"
          autoFocus
          placeholder={t('cmd.ph')}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={onKey}
        />
        <div className="cmdk-list">
          {items.length ? items.map((it, i) => (
            <button key={it.id} className={'cmdk-item' + (i === idx ? ' on' : '')} onClick={() => it.run()}>
              <span>{it.label}</span>
              <span className="mute">{it.sub}</span>
            </button>
          )) : <div className="mute" style={{ padding: 14, textAlign: 'center' }}>{t('cmd.empty')}</div>}
        </div>
      </div>
    </div>
  );
}

/* ---------------- 首次欢迎卡片 ---------------- */
function WelcomeCard({ cfg, go, reload }: { cfg: SettingsView; go: Go; reload: () => void }) {
  const dismiss = async () => { await inv('set-settings', { welcomed: true }).catch(() => {}); reload(); };
  return (
    <div className="card hi welcome" role="region" aria-label={t('wel.aria')}>
      <h2>{t('wel.title', { v: cfg.version })}</h2>
      <ol>
        <li><b>{t('wel.1t')}</b>{t('wel.1')}</li>
        <li><b>{t('wel.2t')}</b>{t('wel.2')}{cfg.hotkey ? t('wel.2hk', { hk: cfg.hotkey }) : ''}{t('wel.dot')}</li>
        <li><b>{t('wel.3t')}</b>{t('wel.3')}</li>
        <li><b>{t('wel.4t')}</b>{t('wel.4')}</li>
      </ol>
      <div className="row" style={{ marginTop: 12, marginBottom: 0 }}>
        <button className="act pri" onClick={dismiss}>{t('wel.done')}</button>
        <button className="act" onClick={() => { dismiss(); go('pri'); }}>{t('wel.seePri')}</button>
      </div>
    </div>
  );
}

/* ---------------- 锁屏 ---------------- */
function Lock({ onOk }: { onOk: () => void }) {
  const [pw, setPw] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    if (!pw.trim()) { setMsg(t('lock.empty')); return; }
    setBusy(true); setMsg('');
    try {
      if (await inv<boolean>('unlock', pw)) onOk();
      else setMsg(t('lock.wrong'));
    } catch (e) {
      setMsg(errMsg(e, t('lock.fail')));
    }
    setBusy(false);
  };

  return (
    <div id="lock" className="on">
      <div className="lock-box">
        <div className="brand-logo" style={{ width: 42, height: 42, fontSize: 18 }}>N</div>
        <h2>{t('lock.title')}</h2>
        <input
          type="password"
          autoFocus
          aria-label={t('lock.label')}
          placeholder={t('lock.ph')}
          value={pw}
          onChange={(e) => setPw(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && submit()}
        />
        <button className="act pri" disabled={busy} onClick={submit}>
          {busy ? t('lock.checking') : t('lock.btn')}
        </button>
        {msg && <div className="tag">{msg}</div>}
        <p className="mute">{t('lock.forgot')}</p>
      </div>
    </div>
  );
}

/* ---------------- 概览 ---------------- */
function Overview({ sp, sm, h, go, toast }: { sp: Speed; sm: Sample | null; h: { rx: number[]; tx: number[] }; go: Go; toast: ToastFn }) {
  const [sys, reloadSys, sysErr] = useLoad<any>(() => inv('get-system'), [], 10000);
  const [procs, reloadProcs, procsErr] = useLoad<any>(() => inv('get-processes'), [], 15000);
  const g = sys?.gpu?.[0], su = sys?.summary;

  const table = (a: any[], k: 'mem' | 'cpu') => (
    <table>
      <thead><tr><th>{t('ov.prog')}</th><th>{k === 'mem' ? t('ov.mem') : 'CPU'}</th></tr></thead>
      <tbody>{a.map((x) => (
        <tr key={x.pid}>
          <td>{x.name} <span className="mute">{x.pid}</span></td>
          <td>{k === 'mem' ? sz(x.mem) : x.cpu.toFixed(1) + '%'}</td>
        </tr>
      ))}</tbody>
    </table>
  );

  return (
    <section className="on">
      <div className="grid g4">
        <div className="card tile"><div className="l">{t('ov.down')}</div><div className="v d">{fmt(sp.rx)}</div></div>
        <div className="card tile"><div className="l">{t('ov.up')}</div><div className="v u">{fmt(sp.tx)}</div></div>
        <div className="card tile"><div className="l">CPU</div><div className="v">{sm ? sm.cpu.toFixed(0) + '%' : '—'}</div></div>
        <div className="card tile">
          <div className="l">{t('ov.mem')}</div>
          <div className="v">{sm ? sm.pct.toFixed(0) + '%' : '—'}</div>
          <div className="l">{sm ? `${sz(sm.used)} / ${sz(sm.total)}` : ''}</div>
        </div>
      </div>

      <div className="card">
        <h2>{t('ui.chart60')}</h2>
        <Chart hx={h.rx} ht={h.tx} />
      </div>

      <FocusMini />
      <HwHistoryCard go={go} />

      <div className="grid g2">
        <div className="card">
          <h2>{t('ov.hw')}</h2>
          {sysErr ? <ErrorBox msg={sysErr} retry={reloadSys} /> : !sys ? <Loading /> : !sys.hwOn ? <Off msg={t('off.hw')} go={go} /> : (
            <>
              {(sys.disks || []).map((d: any) => (
                <div key={d.mount}>
                  {d.mount} <span className="mute">{sz(d.used)} / {sz(d.size)} ({t('ov.free', { v: sz(d.size - d.used) })})</span>
                  <div className="bar"><i style={{ width: d.pct + '%' }} /></div>
                </div>
              ))}
              <div className="mute">
                GPU：{g ? g.name + (g.util != null ? t('ov.gpuUse', { v: g.util }) : t('ov.gpuNoUse')) : t('ov.na')}<br />
                {t('ov.temp')}：{sys.temp ? sys.temp.toFixed(0) + '℃' : t('pn.na')}
                {sys.battery ? <><br />{t('ov.bat')}：{sys.battery.pct}%{sys.battery.charging ? t('ov.charging') : ''}</> : null}<br />
                {t('ov.uptime', { h: Math.floor(sys.uptime / 3600) })}
                {su ? <><br />{t('ov.24h', { c: su.cpu.toFixed(0), cm: su.cpuMax.toFixed(0), m: su.mem.toFixed(0) })}</> : null}
              </div>
            </>
          )}
        </div>

        <div className="card">
          <h2>{t('ov.traffic')}</h2>
          {!sys ? <Loading /> : !sys.netOn ? <Off msg={t('off.net')} go={go} /> : (
            <>
              <div>{t('ov.today')} <span className="d">↓ {sz(sys.today.rx)}</span> &nbsp; <span className="u">↑ {sz(sys.today.tx)}</span></div>
              <div style={{ marginTop: 8 }}>{t('ov.month')} <span className="d">↓ {sz(sys.month.rx)}</span> &nbsp; <span className="u">↑ {sz(sys.month.tx)}</span></div>
              {sys.quotaGB > 0 ? (
                <>
                  <div className="mute" style={{ marginTop: 8 }}>
                    {t('ov.quota', { gb: sys.quotaGB, pct: Math.min(999, ((sys.month.rx + sys.month.tx) / (sys.quotaGB * 1073741824)) * 100).toFixed(0) })}
                  </div>
                  <div className="bar"><i style={{ width: Math.min(100, ((sys.month.rx + sys.month.tx) / (sys.quotaGB * 1073741824)) * 100) + '%' }} /></div>
                </>
              ) : null}
            </>
          )}
        </div>
      </div>

      <div className="card">
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <h2 style={{ margin: 0 }}>{t('ov.top')}</h2>
          <span className="row" style={{ margin: 0 }}>
            <MemTrimBtn toast={toast} />
            <button className="act" onClick={() => go('pm')}>{t('ov.openPm')}</button>
            <button className="act" onClick={() => inv('open-taskmgr').catch(() => {})}>{t('pm.wtm')}</button>
          </span>
        </div>
        {procsErr ? <ErrorBox msg={procsErr} retry={reloadProcs} /> : !procs ? <Loading /> : procs.disabled ? <Off msg={t('off.proc')} go={go} /> : (
          <div className="grid g2">
            <div><div className="mute">{t('ov.byMem')}</div>{table(procs.byMem, 'mem')}</div>
            <div><div className="mute">{t('ov.byCpu')}</div>{table(procs.byCpu, 'cpu')}</div>
          </div>
        )}
      </div>
    </section>
  );
}

function MemTrimBtn({ toast }: { toast: ToastFn }) {
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    try {
      const r = await inv<any>('trim-mem');
      const gain = Math.max(0, r.freed ?? (r.before - r.after));
      toast(r.ok ? t('trim.ok', { n: r.trimmed, v: sz(gain) }) : t('trim.fail', { e: r.error || '' }), r.ok ? 'ok' : 'err');
    } catch (e) { toast(errMsg(e), 'err'); }
    setBusy(false);
  };
  return <button className="act" disabled={busy} onClick={go}>{busy ? t('trim.busy') : t('tray.trim')}</button>;
}

/* ---------------- 网络统计 ---------------- */
function Network({ cfg, reload, go, toast }: { cfg: SettingsView | null; reload: () => void; go: Go; toast: ToastFn }) {
  const [days, setDays] = useState(1);
  const [repDays, setRepDays] = useState<7 | 30>(7);
  const [q, setQ] = useState('');
  const [qd, setQd] = useState('');
  useEffect(() => { const tm = setTimeout(() => setQd(q), 250); return () => clearTimeout(tm); }, [q]);

  const [sys] = useLoad<any>(() => inv('get-system'), []);
  const [ad] = useLoad<any>(() => inv('get-adapters'), []);
  const [rep] = useLoad<TrafficReport & { disabled?: boolean }>(() => inv('get-traffic-report', { days: repDays }), [repDays]);
  const [rec, reloadRec, recErr] = useLoad<any>(() => inv('get-records', { days, q: qd }), [days, qd]);

  const activeProcs = useMemo(() => {
    const rows: any[] = rec?.rows || [];
    const map = new Map<string, { proc: string; count: number; targets: Set<string>; lastAt: number }>();
    for (const r of rows) {
      const name = r.proc || '?';
      let item = map.get(name);
      if (!item) { item = { proc: name, count: 0, targets: new Set(), lastAt: 0 }; map.set(name, item); }
      item.count++;
      if (r.host || r.ip) item.targets.add(`${r.host || r.ip}:${r.port}`);
      if (r.t > item.lastAt) item.lastAt = r.t;
    }
    return [...map.values()].sort((a, b) => b.count - a.count).slice(0, 12);
  }, [rec]);

  const exportCsv = async () => {
    try {
      const r = await inv<any>('export-csv', { days, q: qd });
      if (r.ok) toast(t('ui.savedTo', { p: r.path }), 'ok');
    } catch (e) { toast(errMsg(e, t('net.csvFail')), 'err'); }
  };

  return (
    <section className="on">
      <div className="card">
        <h2>{t('net.a')}</h2>
        {sys && (sys.netOn
          ? <div>{t('ov.today')} <span className="d">↓ {sz(sys.today.rx)}</span> <span className="u">↑ {sz(sys.today.tx)}</span> &emsp; {t('ov.month')} <span className="d">↓ {sz(sys.month.rx)}</span> <span className="u">↑ {sz(sys.month.tx)}</span></div>
          : <Off msg={t('off.net')} go={go} />)}
        <table style={{ marginTop: 8 }}>
          <thead><tr><th>{t('net.nic')}</th><th>{t('net.type')}</th><th>{t('net.rate')}</th><th>IPv4</th><th>{t('net.state')}</th></tr></thead>
          <tbody>{ad && !ad.disabled && ad.list.map((x: any) => (
            <tr key={x.name}>
              <td>{x.name}{x.virtual ? <span className="mute"> ({t('net.virt')})</span> : null}</td>
              <td>{x.type}</td>
              <td>{x.speed > 0 ? x.speed + ' Mbps' : '—'}</td>
              <td>{x.ip4 || '—'}</td>
              <td>{x.up ? t('net.up') : t('net.down')}</td>
            </tr>
          ))}</tbody>
        </table>
      </div>

      {/* 流量周报 / 月报 */}
      <div className="card">
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <h2 style={{ margin: 0 }}>{repDays === 7 ? t('rep.w') : t('rep.m')}</h2>
          <span className="row" style={{ margin: 0 }} role="group" aria-label={t('rep.range')}>
            <button className={'act' + (repDays === 7 ? ' pri' : '')} onClick={() => setRepDays(7)}>{t('rep.7')}</button>
            <button className={'act' + (repDays === 30 ? ' pri' : '')} onClick={() => setRepDays(30)}>{t('rep.30')}</button>
          </span>
        </div>
        {!rep ? <Loading /> : rep.disabled ? <Off msg={t('rep.off')} go={go} /> : (rep.total.rx + rep.total.tx) === 0 ? <p className="mute">{t('rep.empty')}</p> : (
          <>
            <div className="grid g4" style={{ marginBottom: 8 }}>
              <div><div className="mute">{t('rep.totalDown')}</div><b className="d">{sz(rep.total.rx)}</b></div>
              <div><div className="mute">{t('rep.totalUp')}</div><b className="u">{sz(rep.total.tx)}</b></div>
              <div><div className="mute">{t('rep.avg')}</div><b>{sz(rep.avg)}</b></div>
              <div><div className="mute">{t('rep.peak')}</div><b>{rep.peak ? `${rep.peak.day.slice(5)} (${sz(rep.peak.bytes)})` : '—'}</b></div>
            </div>
            <BarChart
              labels={rep.days.map((d) => d.day.slice(5))}
              rx={rep.days.map((d) => d.rx)}
              tx={rep.days.map((d) => d.tx)}
            />
            <p className="mute" style={{ marginTop: 4 }}>{t('rep.note')}</p>
          </>
        )}
      </div>

      <SpeedAlertCard cfg={cfg} reload={reload} />

      <div className="card">
        <h2>{t('net.b')}</h2>
        {rec && !rec.connOn ? <Off msg={t('net.connOff')} go={go} /> : (
          <>
            {!activeProcs.length ? <p className="mute">{t('ui.none')}</p> : (
              <table>
                <thead><tr><th>{t('ov.prog')}</th><th>{t('net.cnt')}</th><th>{t('net.targets')}</th><th>{t('net.last')}</th></tr></thead>
                <tbody>{activeProcs.map((x) => (
                  <tr key={x.proc}>
                    <td><b>{x.proc}</b></td>
                    <td>{x.count}</td>
                    <td className="mute">{[...x.targets].slice(0, 3).join(', ')}{x.targets.size > 3 ? ` +${x.targets.size - 3}` : ''}</td>
                    <td className="mute">{dt(x.lastAt)}</td>
                  </tr>
                ))}</tbody>
              </table>
            )}
            <p className="mute" style={{ marginTop: 8 }}>{t('net.bNote')}</p>
          </>
        )}
      </div>

      <div className="card">
        <h2>{t('net.c')}</h2>
        <div className="row">
          <select value={days} onChange={(e) => setDays(Number(e.target.value))}>
            {[1, 3, 7, 30].map((d) => <option key={d} value={d}>{d}d</option>)}
          </select>
          <input type="text" placeholder={t('net.search')} value={q} onChange={(e) => setQ(e.target.value)} style={{ width: 240 }} />
          <button className="act" onClick={reloadRec}>{t('ui.refresh')}</button>
          <button className="act" onClick={exportCsv}>{t('net.csv')}</button>
          <button className="act danger" onClick={async () => { if (confirm(t('net.clearQ'))) { await inv('clear-records'); reloadRec(); toast(t('net.clear'), 'ok'); } }}>{t('net.clear')}</button>
        </div>
        {recErr ? <ErrorBox msg={recErr} retry={reloadRec} /> : !rec ? <Loading /> : !rec.connOn ? <Off msg={t('off.conn')} go={go} /> : (
          <div style={{ maxHeight: 400, overflow: 'auto' }}>
            <table>
              <thead><tr><th>{t('ui.time')}</th><th>{t('ov.prog')}</th><th>IP / Host</th><th>Port</th><th>{t('net.note')}</th></tr></thead>
              <tbody>
                {(rec.rows || []).slice(0, 200).map((r: any) => (
                  <tr key={r.id}>
                    <td className="mute">{dt(r.t)}</td>
                    <td>{r.proc}</td>
                    <td>{r.host ? `${r.host} (${r.ip})` : r.ip}</td>
                    <td>{r.port}</td>
                    <td className="tag">{r.note}</td>
                  </tr>
                ))}
                {!(rec.rows || []).length && <tr><td colSpan={5} className="mute">{t('ui.none')}</td></tr>}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}

/* ---------------- 系统健康 ---------------- */
function Health({ go, toast }: { go: Go; toast: ToastFn }) {
  const [rep, setRep] = useState<HealthReport | null>(null);
  const [warns, reloadW] = useLoad<any[]>(() => inv('get-warnings'), []);
  const [busy, setBusy] = useState(false);

  useEffect(() => { inv<HealthReport>('last-security').then((r) => r && setRep(r)).catch(() => {}); }, []);
  const run = async () => {
    setBusy(true);
    try { const r = await inv<HealthReport>('run-security'); setRep(r); reloadW(); }
    catch (e) { toast(errMsg(e), 'err'); }
    setBusy(false);
  };
  const quickScan = async () => {
    if (!confirm(t('hl.qsQ'))) return;
    setBusy(true);
    try { const ok = await inv<boolean>('quick-scan'); toast(ok ? t('hl.ok') : t('hl.fail'), ok ? 'ok' : 'err'); }
    catch (e) { toast(errMsg(e), 'err'); }
    setBusy(false);
  };

  return (
    <section className="on">
      <div className="card">
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <div>
            <h2>{t('tab.hl')}</h2>
            {rep && rep.score != null && <div className="score">{rep.score}</div>}
            {rep?.at ? <div className="mute">{t('hl.at', { t: dt(rep.at) })}</div> : null}
          </div>
          <div className="row">
            <button className="act pri" disabled={busy} onClick={run}>{busy ? t('ui.working') : t('hl.again')}</button>
            <button className="act" disabled={busy} onClick={quickScan}>{t('hl.qs')}</button>
            <button className="act" onClick={() => go('av')}>{t('hl.goAv')}</button>
            <button className="act" onClick={() => go('boot')}>{t('tab.boot')}</button>
          </div>
        </div>
        {rep?.disabled ? <Off msg={t('off.health')} go={go} /> : rep ? (
          rep.items.map((it) => (
            <div className={'sec ' + it.status} key={it.id}>
              <div className="dot" />
              <div style={{ flex: 1 }}>
                <b>{it.title}</b>
                <p>{it.detail}</p>
                {it.advice && <p style={{ color: 'var(--ink-2)' }}>{t('hl.adv')}：{it.advice}</p>}
                {(it.evidence || (it.list && it.list.length)) ? (
                  <details>
                    <summary>{t('hl.ev')}</summary>
                    {it.evidence && <div>{it.evidence}</div>}
                    {(it.list || []).map((x, i) => <div key={i}>{x}</div>)}
                  </details>
                ) : null}
              </div>
            </div>
          ))
        ) : <p className="mute">{t('ui.empty')}</p>}
      </div>

      <div className="card">
        <h2>{t('hl.hist')}</h2>
        {!warns ? <Loading /> : !warns.length ? <p className="mute">{t('ui.none')}</p> : (
          <table>
            <thead><tr><th>{t('ui.time')}</th><th>{t('hl.content')}</th></tr></thead>
            <tbody>{warns.map((w: any) => (
              <tr key={w.id}><td className="mute">{dt(w.t)}</td><td><b>{w.title}</b> {w.detail ? <span className="mute">— {w.detail}</span> : null}</td></tr>
            ))}</tbody>
          </table>
        )}
      </div>
    </section>
  );
}

/* ---------------- 宠物与换装 ---------------- */
function Pets({ cfg, reload, toast }: { cfg: SettingsView | null; reload: () => void; toast: ToastFn }) {
  const [gr] = useLoad<any>(() => inv('get-growth'), []);
  const [ach] = useLoad<any[]>(() => inv('get-achievements'), []);
  const thumbs = useMemo(() => { try { return cfg?.safe ? {} : thumbnails(); } catch { return {}; } }, [cfg?.safe]);
  const pick = async (id: string) => {
    try { await inv('set-settings', { pet: id }); reload(); }
    catch (e) { toast(errMsg(e), 'err'); }
  };

  return (
    <section className="on">
      <div className="card">
        <h2>{t('pt.choose')}</h2>
        <div className="pets">
          {PETS.map((p) => (
            <button key={p.id} className={'pc' + (cfg?.pet === p.id ? ' on' : '')} onClick={() => pick(p.id)}>
              {thumbs[p.id] ? <img src={thumbs[p.id]} alt={t('pet.' + p.id)} /> : <div className="em">{p.emoji}</div>}
              <span>{t('pet.' + p.id)}</span>
            </button>
          ))}
        </div>
        <p className="mute" style={{ marginTop: 8 }}>{t('pt.tip')}</p>
      </div>

      <Wardrobe cfg={cfg} reload={reload} />

      <div className="grid g2">
        <div className="card">
          <h2>{t('pt.growth')}</h2>
          {!gr ? <Loading /> : (
            <>
              <div className="score">Lv.{gr.level}</div>
              <div className="mute">{t('pt.xp', { xp: gr.xp, next: gr.next, d: gr.daysUsed, total: sz(gr.total) })}</div>
              <div className="bar"><i style={{ width: Math.min(100, ((gr.xp - gr.cur) / Math.max(1, gr.next - gr.cur)) * 100) + '%' }} /></div>
            </>
          )}
        </div>
        <div className="card">
          <h2>{t('pt.ach')}</h2>
          {!ach ? <Loading /> : ach.map((a: any) => (
            <div key={a.id || a.name} className={'ach' + (a.done ? '' : ' lock')}>
              {a.done ? '🏆 ' : '🔒 '}<b>{a.name}</b> <span className="mute">— {a.desc}</span>
            </div>
          ))}
        </div>
      </div>

      {cfg && (
        <div className="card">
          <h2>{t('pt.anim')}</h2>
          <p className="mute" style={{ marginBottom: 8 }}>{t('pt.animNote')}</p>
          {Object.keys(cfg.anim).map((k) => (
            <Toggle key={k} id={'anim-' + k} label={t('anim.' + k)} checked={!!cfg.anim[k]} onChange={(v) => inv('set-settings', { anim: { [k]: v } }).then(reload).catch((e) => toast(errMsg(e), 'err'))} />
          ))}
        </div>
      )}
    </section>
  );
}

/* ---------------- 隐私与数据 ---------------- */
const PRIV_KEYS = ['net', 'hw', 'conn', 'dns', 'proc', 'health', 'fullscreenHide', 'probe'];

function Privacy({ cfg, reload, toast }: { cfg: SettingsView | null; reload: () => void; toast: ToastFn }) {
  const [dbs] = useLoad<any>(() => inv('db-status'), []);
  const [pw, setPw] = useState('');

  const setPriv = async (k: string, v: boolean) => {
    try { await inv('set-settings', { privacy: { [k]: v } }); reload(); }
    catch (e) { toast(errMsg(e), 'err'); }
  };

  const setPassword = async (clear = false) => {
    if (!clear && pw.length < 4 && !confirm(t('pri.pwShort'))) return;
    if (clear && !confirm(t('pri.pwDelQ'))) return;
    try {
      await inv('set-password', clear ? '' : pw);
      setPw('');
      reload();
      toast(clear ? t('pri.pwDelOk') : t('pri.pwOk'), 'ok');
    } catch (e) { toast(errMsg(e), 'err'); }
  };

  if (!cfg) return <div className="card"><Loading /></div>;
  return (
    <section className="on">
      {!cfg.onboarded && (
        <div className="card hi">
          <h2>{t('pri.first')}</h2>
          <p className="mute">{t('pri.firstD')}</p>
          <button className="act pri" style={{ marginTop: 10 }} onClick={() => inv('ack-privacy').then(reload)}>{t('wel.done')}</button>
        </div>
      )}

      <div className="card">
        <h2>{t('tab.pri')}</h2>
        {PRIV_KEYS.map((k) => (
          <Toggle key={k} id={'priv-' + k} label={t('priv.name.' + k)} checked={!!cfg.privacy[k]} onChange={(v) => setPriv(k, v)} />
        ))}
        <Toggle id="priv-newproc" label={t('priv.name.newProc')} checked={!!cfg.newProc?.on} onChange={(v) => inv('set-settings', { newProc: { on: v } }).then(reload)} />
      </div>

      <div className="card">
        <h2>{t('pri.lock')}</h2>
        <div className="row">
          <input type="password" placeholder={t('lock.ph')} value={pw} onChange={(e) => setPw(e.target.value)} />
          <button className="act pri" disabled={!pw} onClick={() => setPassword(false)}>{t('pri.pwSet')}</button>
          {cfg.hasLock && <button className="act danger" onClick={() => setPassword(true)}>{t('pri.pwDel')}</button>}
        </div>
      </div>

      <div className="card">
        <h2>{t('pri.data')}</h2>
        {dbs && <p className="mute" style={{ marginBottom: 10 }}>DB: {dbs.ok ? 'OK' : dbs.error} · DPAPI: {dbs.encAvailable ? 'ON' : 'OFF'} · {dbs.dataDir}</p>}
        <div className="row">
          <button className="act" onClick={() => inv('open-data-dir')}>{t('pri.openDir')}</button>
          <button className="act" onClick={async () => { const r = await inv<any>('backup-db'); toast(r.ok ? t('pri.bakOk', { p: r.path }) : (r.msg || t('pri.bakFail')), r.ok ? 'ok' : 'err'); }}>{t('pri.bak')}</button>
          <button className="act" onClick={async () => { const r = await inv<any>('export-diag'); if (r.ok) toast(t('ui.savedTo', { p: r.path }), 'ok'); else if (r.msg) toast(r.msg, 'err'); }}>{t('pri.diag')}</button>
          <button className="act danger" onClick={async () => { if (confirm(t('pri.clearAllQ'))) { await inv('clear-all'); toast(t('pri.clearAllOk'), 'ok'); } }}>{t('pri.clearAll')}</button>
        </div>
      </div>
    </section>
  );
}

/* ---------------- 系统更新 ---------------- */
function Upd({ toast }: { toast: ToastFn }) {
  const [d, setD] = useState<any>(null);
  const [busy, setBusy] = useState(false);

  const check = async (online: boolean) => {
    setBusy(true);
    try { setD(await inv('check-updates', { online })); }
    catch (e) { toast(errMsg(e), 'err'); }
    setBusy(false);
  };
  useEffect(() => { inv('last-updates').then((x) => x ? setD(x) : check(false)).catch(() => {}); }, []);

  return (
    <section className="on">
      <div className="card">
        <h2>{t('tab.upd')}</h2>
        <div className="row">
          <button className="act" disabled={busy} onClick={() => check(false)}>{t('upd.localBtn')}</button>
          <button className="act pri" disabled={busy} onClick={() => check(true)}>{busy ? t('upd.checking') : t('upd.check')}</button>
          <button className="act" onClick={() => inv('open-winupdate')}>{t('upd.open')}</button>
        </div>
        {!d ? <Loading /> : (
          <>
            <p className="mute">{d.os || ''} · {d.pendingReboot ? '⚠ Pending Reboot' : 'OK'}{d.error ? ' · ' + d.error : ''}</p>
            {(d.items || []).length ? (
              <table style={{ marginTop: 10 }}>
                <thead><tr><th>{t('upd.title')}</th><th>{t('upd.cat')}</th><th>KB</th><th>{t('upd.size')}</th></tr></thead>
                <tbody>{d.items.map((u: any, i: number) => (
                  <tr key={i}><td>{u.title}</td><td className="mute">{u.category}</td><td className="mute">{u.kb}</td><td className="mute">{u.size ? sz(u.size) : '—'}</td></tr>
                ))}</tbody>
              </table>
            ) : <p className="mute" style={{ marginTop: 8 }}>{t('upd.latest')}</p>}
          </>
        )}
      </div>
    </section>
  );
}

/* ---------------- VPN（sing-box） ---------------- */
function Vpn({ toast }: { toast: ToastFn }) {
  const [s, setS] = useState<any>(null);
  const [busy, setBusy] = useState(false);

  const load = () => inv('vpn-status').then(setS).catch(() => {});
  useEffect(() => {
    load();
    return window.netpet.on('vpn', (v) => setS((o: any) => ({ ...(o || {}), ...v })));
  }, []);

  const pick = async (kind: 'exe' | 'config') => {
    const r = await inv<any>('vpn-pick', { kind });
    if (r.error) toast(r.error, 'err');
    load();
  };

  const toggle = async () => {
    setBusy(true);
    try {
      if (s?.state === 'running' || s?.state === 'starting') await inv('vpn-stop');
      else { const r = await inv<any>('vpn-start'); if (r && !r.ok && r.error) toast(r.error, 'err'); }
    } catch (e) { toast(errMsg(e), 'err'); }
    setBusy(false);
    load();
  };

  if (!s) return <div className="card"><Loading /></div>;
  const running = s.state === 'running' || s.state === 'starting';
  return (
    <section className="on">
      <div className="card">
        <h2>VPN (sing-box)</h2>
        <div className="set"><span>{t('vpn.exe')}: <code>{s.exe || '—'}</code></span><button className="act" disabled={running} onClick={() => pick('exe')}>{t('ui.choose')}</button></div>
        <div className="set"><span>{t('vpn.cfg')}: <code>{s.config || '—'}</code></span><button className="act" disabled={running} onClick={() => pick('config')}>{t('ui.choose')}</button></div>
        <Toggle id="vpn-proxy" label={t('vpn.proxy')} checked={!!s.sysProxy} disabled={running} onChange={(v) => inv('vpn-set', { sysProxy: v }).then(load)} />
        <div className="row" style={{ marginTop: 12 }}>
          <button className={'act' + (running ? ' danger' : ' pri')} disabled={busy || s.safe || !s.exe || !s.config} onClick={toggle}>
            {running ? t('vpn.disc') : t('vpn.conn')}
          </button>
          <span className="mute">{s.state}{s.error ? ' · ' + s.error : ''}</span>
        </div>
        {s.logs?.length ? <pre style={{ maxHeight: 220, marginTop: 10 }}>{s.logs.join('\n')}</pre> : null}
      </div>
    </section>
  );
}

/* ---------------- 启动管理 ---------------- */
function Boot({ toast }: { toast: ToastFn }) {
  const [d, reload, err] = useLoad<{ ok: boolean; items: StartupItem[]; error?: string }>(() => inv('list-startup'), []);
  const toggle = async (it: StartupItem) => {
    const r = await inv<any>('set-startup', { id: it.id, enabled: !it.enabled });
    toast(r.ok ? (it.enabled ? t('boot.disOk') : t('boot.enOk')) : (r.error || t('err.generic')), r.ok ? 'ok' : 'err');
    reload();
  };

  return (
    <section className="on">
      <div className="card">
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <h2 style={{ margin: 0 }}>{t('tab.boot')}</h2>
          <span className="row" style={{ margin: 0 }}>
            <button className="act" onClick={reload}>{t('ui.refresh')}</button>
            <button className="act" onClick={() => inv('open-taskmgr-startup')}>{t('pm.wtm')}</button>
          </span>
        </div>
        {err ? <ErrorBox msg={err} retry={reload} /> : !d ? <Loading /> : (
          <table>
            <thead><tr><th>{t('pm.name')}</th><th>{t('boot.src')}</th><th>{t('net.state')}</th><th></th></tr></thead>
            <tbody>{d.items.map((it) => (
              <tr key={it.id}>
                <td>{it.flagged ? '⚠ ' : ''}<b>{it.name}</b><div className="mute" style={{ fontSize: 11 }}>{it.command}</div></td>
                <td className="mute">{it.srcName}</td>
                <td>{it.enabled ? t('boot.en') : t('boot.dis')}</td>
                <td>
                  <div className="row" style={{ margin: 0 }}>
                    {it.canToggle && <button className="act" onClick={() => toggle(it)}>{it.enabled ? t('boot.disBtn') : t('boot.enBtn')}</button>}
                    {it.exe && <button className="act" onClick={() => inv('show-startup-file', { id: it.id })}>{t('pm.reveal')}</button>}
                  </div>
                </td>
              </tr>
            ))}</tbody>
          </table>
        )}
      </div>
    </section>
  );
}

/* ---------------- 系统清理 ---------------- */
function Clean({ toast }: { toast: ToastFn }) {
  const [items, setItems] = useState<JunkScan[] | null>(null);
  const [sel, setSel] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<JunkClean[] | null>(null);

  const scan = async () => {
    setBusy(true); setRes(null);
    try {
      const r = await inv<JunkScan[]>('scan-junk');
      setItems(r);
      setSel(Object.fromEntries(r.filter((x) => x.size > 0 && x.id !== 'netpet-logs').map((x) => [x.id, true])));
    } catch (e) { toast(errMsg(e), 'err'); }
    setBusy(false);
  };
  useEffect(() => { scan(); }, []);

  const clean = async () => {
    const ids = Object.keys(sel).filter((k) => sel[k]);
    if (!ids.length || !confirm(t('cl.q'))) return;
    setBusy(true);
    try {
      const r = await inv<JunkClean[]>('clean-junk', { ids });
      setRes(r);
      const freed = r.reduce((a, x) => a + x.freed, 0);
      toast(t('cl.ok', { v: sz(freed) }), 'ok');
      scan();
    } catch (e) { toast(errMsg(e), 'err'); }
    setBusy(false);
  };

  return (
    <section className="on">
      <div className="card">
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <h2 style={{ margin: 0 }}>{t('tab.clean')}</h2>
          <span className="row" style={{ margin: 0 }}>
            <button className="act" disabled={busy} onClick={scan}>{t('ui.refresh')}</button>
            <button className="act pri" disabled={busy || !Object.values(sel).some(Boolean)} onClick={clean}>{busy ? t('cl.cleaning') : t('cl.go')}</button>
          </span>
        </div>
        <p className="mute" style={{ marginBottom: 10 }}>{t('cl.note')}</p>
        {!items ? <Loading /> : (
          <table>
            <thead><tr><th></th><th>{t('cl.pick')}</th><th>{t('cl.files')}</th><th>{t('upd.size')}</th></tr></thead>
            <tbody>{items.map((x) => (
              <tr key={x.id}>
                <td><input type="checkbox" checked={!!sel[x.id]} onChange={(e) => setSel((o) => ({ ...o, [x.id]: e.target.checked }))} /></td>
                <td><b>{x.name}</b><div className="mute">{x.desc}</div></td>
                <td className="mute">{x.files}</td>
                <td><b>{sz(x.size)}</b></td>
              </tr>
            ))}</tbody>
          </table>
        )}
        {res && <p className="mute" style={{ marginTop: 10 }}>{res.map((r) => `${r.id}: ${sz(r.freed)}`).join(' · ')}</p>}
      </div>
    </section>
  );
}

/* ---------------- 检查更新 ---------------- */
function SelfUpdate({ toast }: { toast: ToastFn }) {
  const [d, setD] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { inv('last-self-update').then((x) => x && setD(x)).catch(() => {}); }, []);
  const check = async () => {
    setBusy(true);
    try { setD(await inv('check-self-update')); }
    catch (e) { toast(errMsg(e), 'err'); }
    setBusy(false);
  };
  return (
    <div className="row" style={{ marginTop: 8 }}>
      <button className="act" disabled={busy} onClick={check}>{busy ? t('su.checking') : t('su.check')}</button>
      {d && d.ok && d.newer && <button className="act pri" onClick={() => inv('open-release')}>{t('su.open')} ({d.latest})</button>}
      {d && <span className="mute">{d.ok ? (d.newer ? t('su.newer', { v: d.latest }) : t('su.latest')) : d.error}</span>}
    </div>
  );
}

/* ---------------- 设置 ---------------- */
function Settings({ cfg, rt, reload, toast }: { cfg: SettingsView | null; rt: Runtime; reload: () => void; toast: ToastFn }) {
  const [petSt, reloadPet] = useLoad<PetStatus>(() => inv('get-pet-status'), []);
  const save = async (p: unknown) => {
    try { await inv('set-settings', p); reload(); }
    catch (e) { toast(errMsg(e, t('err.save')), 'err'); }
  };

  const exportCfg = async () => {
    const r = await inv<any>('export-settings');
    if (r.ok) toast(t('ui.savedTo', { p: r.path }), 'ok');
  };

  const importCfg = async () => {
    const r = await inv<any>('import-settings');
    if (r.canceled) return;
    if (!r.ok) { toast(r.error || t('imp.read'), 'err'); return; }
    if (r.needConfirm) {
      const ok = confirm(t('imp.q', { list: r.newly.join(' / ') }));
      if (!ok) { toast(t('set.impCancel')); return; }
      await inv('import-settings', { apply: true, patch: r.patch });
    }
    reload();
    toast(t('imp.go'), 'ok');
  };

  if (!cfg) return <div className="card"><Loading /></div>;
  return (
    <section className="on">
      <div className="card">
        <h2>{t('tab.set')}</h2>
        <div className="set">
          <span>{t('tray.lang')}</span>
          <select value={cfg.language || 'auto'} onChange={(e) => save({ language: e.target.value })}>
            <option value="auto">{t('lang.auto')}</option>
            <option value="zh">中文</option>
            <option value="en">English</option>
          </select>
        </div>
        <Toggle id="s-auto" label={t('tray.autostart')} checked={cfg.autostart} onChange={(v) => save({ autostart: v })} />
        <Toggle id="s-top" label={t('set.top')} checked={cfg.alwaysOnTop} onChange={(v) => save({ alwaysOnTop: v })} />
        <Toggle id="s-comp" label={t('set.compact')} desc={t('set.compactN')} checked={cfg.compact} onChange={(v) => save({ compact: v })} />
        <Toggle id="s-pass" label={t('tray.pass')} checked={rt.passthrough} onChange={(v) => inv('set-runtime', { passthrough: v })} />
        <div className="set">
          <span>{t('set.hk')}{cfg.hotkey && cfg.hotkeyOk === false ? <span className="tag"> ({t('set.hkBusy')})</span> : null}</span>
          <select value={cfg.hotkey || ''} onChange={(e) => save({ hotkey: e.target.value })}>
            {HOTKEYS.map((x) => <option key={x.id} value={x.id}>{x.id ? x.label : t('hk.off')}</option>)}
          </select>
        </div>
        <div className="set">
          <span>{t('pm.hk')}{cfg.procHotkey && cfg.procHotkeyOk === false ? <span className="tag"> ({t('set.hkBusy')})</span> : null}</span>
          <select value={cfg.procHotkey || ''} onChange={(e) => save({ procHotkey: e.target.value })}>
            {PROC_HOTKEYS.map((x) => <option key={x.id} value={x.id}>{x.id ? x.label : t('hk.off')}</option>)}
          </select>
        </div>
        <div className="set">
          <span>{t('set.memAlert')}</span>
          <select value={cfg.memAlert} onChange={(e) => save({ memAlert: Number(e.target.value) })}>
            {[80, 85, 90, 95].map((v) => <option key={v} value={v}>{v}%</option>)}
          </select>
        </div>
        <div className="set">
          <span>{t('set.ret')}</span>
          <select value={cfg.retentionDays} onChange={(e) => save({ retentionDays: Number(e.target.value) })}>
            {[7, 30, 90].map((v) => <option key={v} value={v}>{v}d</option>)}
          </select>
        </div>
        <div className="set">
          <span>{t('set.quota')}</span>
          <input type="number" min={0} max={100000} style={{ width: 110 }} value={cfg.quota?.gb ?? 0} onChange={(e) => save({ quota: { gb: Number(e.target.value) } })} />
        </div>
        <div className="set">
          <span>{t('set.sit')}</span>
          <select value={cfg.remind?.sit ?? 0} onChange={(e) => save({ remind: { sit: Number(e.target.value) } })}>
            {[0, 30, 45, 60, 90, 120].map((v) => <option key={v} value={v}>{v ? t('set.every', { v }) : t('hk.off')}</option>)}
          </select>
        </div>
        <div className="set">
          <span>{t('set.water')}</span>
          <select value={cfg.remind?.water ?? 0} onChange={(e) => save({ remind: { water: Number(e.target.value) } })}>
            {[0, 30, 45, 60, 90, 120].map((v) => <option key={v} value={v}>{v ? t('set.every', { v }) : t('hk.off')}</option>)}
          </select>
        </div>
      </div>

      <div className="card">
        <h2>{t('set.io')}</h2>
        <div className="row" style={{ marginBottom: 0 }}>
          <button className="act" onClick={exportCfg}>{t('set.export')}</button>
          <button className="act" onClick={importCfg}>{t('set.import')}</button>
          <button className="act" onClick={async () => { await inv('reset-pet'); reloadPet(); toast(t('tray.reset'), 'ok'); }}>{t('tray.reset')}</button>
          {petSt && <span className="mute">{petSt.visible ? 'Visible' : 'Hidden'}</span>}
        </div>
      </div>

      <div className="card">
        <h2>{t('set.about')}</h2>
        <p className="mute">NetPet v{cfg.version} · {t('set.aboutN')}</p>
        <SelfUpdate toast={toast} />
      </div>
    </section>
  );
}
