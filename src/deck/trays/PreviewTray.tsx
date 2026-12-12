// PreviewTray.tsx — PREVIEW: replay the scenario the deck is about to export,
// without EuroScope (PREVIEW tray v1). It parses the exact .scn text EXPORT
// would write, flies every aircraft along its $ROUTE on the CoFrance-v2 radar
// background, lists the scenario's faults and the separation losses that
// happen if nobody intervenes, and scrubs time with one slider at ×1–×16.
//
// FULL gives the tray the whole window. SEP measures between two aircraft:
// the distance now and the closest they get from now on (src/sim/measure.ts).
// MAPS switches the maps of the unit on and off; the choice is kept per unit.
//
// Read-only: the tray never changes the scenario or the navdata. It is Stage
// 1 — a tester, not a simulator the trainee controls. Drawing is ported from
// the standalone scenario tester (app.js); the engine is src/sim/engine.ts.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Tray } from "../Tray";
import { DeckKey, Latch } from "../ui";
import * as E from "../../sim/engine";
import { navFromDeck } from "../../sim/navFromDeck";
import { checks, splitUnresolved } from "../../sim/checks";
import * as M from "../../sim/cofrance";
import * as MS from "../../sim/measure";
import { storage, KEYS } from "../../state/storage";

const D2R = Math.PI / 180;
const SPEEDS = [1, 2, 4, 8, 16];
// Scope colours: CoFrance's, not the deck's.
const COL: Record<string, string> = {
  arr: "#63BBD9",
  dep: "#D597A3",
  ovf: "#CDCDCD",
  off: "#7d868a",
  sel: "#ffffff",
};
// The SEP tool's line and label: plain, a loss ahead, a loss now.
const MEAS = { line: "#E4E8EA", ahead: "#F2B84B", lost: "#FF6B57" };
const INPUT =
  "h-8 bg-inset border border-bd3 rounded-md px-2 font-mono text-[11.5px] text-tx1 outline-none focus:border-cy-fg";
const HEAD = "text-[9.5px] font-bold tracking-[0.1em] text-tx8";
const fmtT = (s: number) => {
  s = Math.max(0, Math.round(s));
  const h = Math.floor(s / 3600),
    m = Math.floor((s % 3600) / 60),
    x = s % 60;
  return (h ? h + ":" : "") + String(m).padStart(2, "0") + ":" + String(x).padStart(2, "0");
};
/** The part of a segment inside the w × h scope (Liang–Barsky); null if none. */
function clipSegment(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  w: number,
  h: number,
): [number, number, number, number] | null {
  const dx = x2 - x1,
    dy = y2 - y1;
  let t0 = 0,
    t1 = 1;
  for (const [p, q] of [
    [-dx, x1],
    [dx, w - x1],
    [-dy, y1],
    [dy, h - y1],
  ]) {
    if (p === 0) {
      if (q < 0) return null;
    } else {
      const r = q / p;
      if (p < 0) t0 = Math.max(t0, r);
      else t1 = Math.min(t1, r);
    }
  }
  return t0 > t1 ? null : [x1 + t0 * dx, y1 + t0 * dy, x1 + t1 * dx, y1 + t1 * dy];
}
const altStr = (a: number) =>
  (a >= 5000 ? "F" : "A") + String(Math.round(a / 100)).padStart(3, "0");

// ---------- computation (recompute() in app.js) ----------
interface Sim {
  scn: any;
  routes: any[];
  tracks: E.Track[];
  kinds: string[];
  issues: any[];
  /** Per aircraft: unresolved route points that are faults, and the tail beyond the file. */
  splits: { head: any[]; tail: any[] }[];
  T: number;
  noNav: boolean;
}
function computeSim(output: string, nav: E.Nav | null): Sim {
  const scn = E.parseScenario(output || "");
  const A = scn.aircraft;
  const routes = A.map((a: any) => E.resolveRoute(a, nav, scn));
  const tracks: E.Track[] = A.map((a: any, i: number) =>
    isFinite(a.lat) && isFinite(a.lon)
      ? E.simulate(a, routes[i], { dt: 2 })
      : { t0: Math.round(a.start * 60), dt: 2, n: 0, endStep: -1 },
  );
  let T = 60;
  for (const tr of tracks) T = Math.max(T, tr.t0 + tr.n * tr.dt);
  T = Math.ceil(T / 60) * 60;
  const freq: Record<string, number> = {};
  A.forEach((a: any) => {
    if (a.dest) freq[a.dest] = (freq[a.dest] || 0) + 1;
  });
  const top = Object.keys(freq).sort((x, y) => freq[y] - freq[x])[0];
  const kinds = A.map((a: any) => {
    const nearField = scn.ils.some((l: any) => E.distNM(a.lat, a.lon, l.lat, l.lon) < 12);
    return nearField && a.alt < 8000 ? "dep" : scn.ils.length && a.dest === top ? "arr" : "ovf";
  });
  const splits = A.map((a: any, i: number) => splitUnresolved(a, routes[i], nav));
  return { scn, routes, tracks, kinds, issues: checks(scn, nav, routes), splits, T, noNav: !nav };
}

/** A scenario's identity: its main airport, ILS lines and first controller.
 *  A recompute of the same scenario (an edit, the pseudo-pilot) keeps the
 *  view, the selection, the playhead and the user's overrides; another
 *  scenario starts fresh. */
function identityOf(scn: any) {
  const cnt: Record<string, number> = {};
  for (const a of scn.aircraft)
    for (const k of [a.dest, a.origin]) if (k) cnt[k] = (cnt[k] || 0) + 1;
  const top = Object.keys(cnt).sort((x, y) => cnt[y] - cnt[x] || x.localeCompare(y))[0] || "";
  return [
    top,
    scn.ils
      .map((l: any) => l.name)
      .sort()
      .join(","),
    scn.controllers[0]?.callsign || "",
  ].join("|");
}

export function PreviewTray({
  open,
  close,
  output,
  waypoints,
  airports,
  runways,
  stars,
  toast,
  icao,
}: any) {
  // ---------- the replay, recomputed only while open (the last one kept) ----------
  const lastSim = useRef<{ key: any[]; sim: Sim } | null>(null);
  const sim: Sim | null = useMemo(() => {
    if (!open) return lastSim.current?.sim || null;
    const key = [output, waypoints, airports, runways, stars];
    if (lastSim.current && lastSim.current.key.every((k, i) => k === key[i]))
      return lastSim.current.sim;
    const hasNav = (waypoints || []).length > 0 || (airports || []).length > 0;
    const nav = hasNav ? navFromDeck(waypoints, airports, runways, stars) : null;
    const s = computeSim(output, nav);
    lastSim.current = { key, sim: s };
    return s;
  }, [open, output, waypoints, airports, runways, stars]);

  const scnId = useMemo(() => (sim ? identityOf(sim.scn) : ""), [sim]);

  // Separation minimum: 3 NM with ILS lines, else 5 NM (both with 1000 ft).
  // Set per scenario; a choice made while it is edited stays.
  const [sep, setSep] = useState(5);
  useEffect(() => {
    if (sim) setSep(sim.scn.ils.length ? 3 : 5);
  }, [scnId]); // eslint-disable-line react-hooks/exhaustive-deps
  const flying = useMemo(() => (sim ? sim.tracks.map((t, i) => (t.n ? i : -1)) : []), [sim]);
  const conflicts = useMemo(() => {
    if (!sim) return [];
    const idx = flying.filter((i) => i >= 0);
    return E.probeConflicts(
      idx.map((i) => sim.tracks[i]),
      { latSep: sep, vertSep: 1000 },
    ).map((c: any) => ({ ...c, a: idx[c.a], b: idx[c.b] }));
  }, [sim, sep, flying]);
  const load = useMemo(
    () =>
      sim
        ? E.loadSeries(
            sim.tracks.filter((t) => t.n),
            sim.T,
            60,
          )
        : [],
    [sim],
  );

  // ---------- maps ----------
  const [maps, setMaps] = useState<{ status: string; units: M.MapUnit[] }>({
    status: "idle",
    units: [],
  });
  useEffect(() => {
    if (!open || maps.status === "ready" || maps.status === "loading") return;
    // Unreachable last time: retry on this open.
    setMaps((m) => ({ ...m, status: "loading" }));
    M.loadManifest()
      .then((man) => setMaps({ status: "ready", units: M.buildUnits(man) }))
      .catch(() => setMaps({ status: "offline", units: [] }));
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  // The unit follows the scenario; a choice in the select overrides it for
  // that scenario only.
  const [unitPick, setUnitPick] = useState<{ id: string; label: string } | null>(null);
  const autoPick = useMemo(() => {
    const us = maps.units;
    if (!us.length) return null;
    return M.autoUnit(us, sim?.scn, icao) || us.find((u) => u.key === "LFPG") || us[0];
  }, [maps.units, sim, icao]);
  const picked = unitPick && unitPick.id === scnId ? unitPick.label : "";
  const unit = useMemo(
    () => (picked && maps.units.find((u) => u.label === picked)) || autoPick,
    [maps.units, picked, autoPick],
  );
  const layers = useMemo(() => (unit ? M.layersFor(unit) : []), [unit]);
  const [layersReady, setLayersReady] = useState(0);
  // the unit whose maps have been fetched (MAPS marks one that never came)
  const [fetched, setFetched] = useState<typeof layers | null>(null);
  useEffect(() => {
    if (!open || !layers.length) return;
    let live = true;
    // Every layer of the unit, shown or not: runway and sector activation
    // rules often live in layers that are off by default.
    M.loadLayers(layers.map((l) => l.path)).then(() => {
      if (!live) return;
      setLayersReady((n) => n + 1);
      setFetched(layers);
    });
    return () => {
      live = false;
    };
  }, [open, layers]);
  const rules = useMemo(() => M.collectRules(layers), [layers, layersReady]); // eslint-disable-line react-hooks/exhaustive-deps
  // MAPS: which maps of the unit are drawn. The default is CoFrance's own;
  // what the user switches is kept per unit, across sessions.
  const [mapPicks, setMapPicks] = useState<Record<string, M.LayerPick>>(() =>
    M.readPicks(storage.get(KEYS.previewMaps)),
  );
  const mapPicksRef = useRef(mapPicks);
  const mapPick = unit ? mapPicks[M.unitId(unit)] : undefined;
  const shown = useMemo(() => M.shownLayers(layers, mapPick), [layers, mapPick]);
  const feats = useMemo(
    () => M.buildFeats(layers, shown),
    [layers, layersReady, shown], // eslint-disable-line react-hooks/exhaustive-deps
  );
  /** Switch these maps of the unit (`on` null: back to the default). */
  const switchMaps = (paths: string[], on: boolean | null) => {
    if (!unit) return;
    const id = M.unitId(unit);
    const all = { ...mapPicksRef.current };
    const next = on === null ? {} : M.switchLayers(layers, all[id], paths, on);
    if (Object.keys(next).length) all[id] = next;
    else delete all[id];
    mapPicksRef.current = all;
    setMapPicks(all);
    // (a write that storage refuses is retried by FREE SPACE, from here)
    M.mapsChoice.now = all;
    if (Object.keys(all).length) storage.set(KEYS.previewMaps, all);
    else storage.del(KEYS.previewMaps);
  };
  const [mapsOpen, setMapsOpen] = useState(false);
  const mapsBox = useRef<HTMLSpanElement>(null);
  // The menu closes on a click anywhere else, with the tray, and when the
  // unit changes under it. A click on the scope that closes it does nothing
  // else there: it does not also drop the selection or a pick half made.
  useEffect(() => {
    if (!mapsOpen) return;
    const away = (e: PointerEvent) => {
      if (mapsBox.current?.contains(e.target as Node)) return;
      setMapsOpen(false);
      if (e.target === cvRef.current) e.stopPropagation();
    };
    window.addEventListener("pointerdown", away, true);
    return () => window.removeEventListener("pointerdown", away, true);
  }, [mapsOpen]);
  useEffect(() => setMapsOpen(false), [open, unit]);
  // Runways in use: inferred from the scenario's ILS lines; the user can override.
  const derivedRw = useMemo(() => M.deriveRunways(rules, sim?.scn.ils || []), [rules, sim]);
  const [rwPick, setRwPick] = useState<M.ActiveRunways | null>(null);
  useEffect(() => setRwPick(null), [unit, scnId]);
  const rw = rwPick || derivedRw;
  const rwIcaos = Object.keys(rules.rw).sort();
  const mainIcao =
    rwIcaos.find((i) => rw[i]?.arr.length && unit?.key === i) ||
    rwIcaos.find((i) => rw[i]?.arr.length);
  const rwSummary = mainIcao
    ? `${mainIcao} landing ${rw[mainIcao].arr.join(" ") || "none"}` +
      (rw[mainIcao].dep.length ? `, departing ${rw[mainIcao].dep.join(" ")}` : "")
    : "no runway configuration";
  const [rwOpen, setRwOpen] = useState(false);
  const toggleRw = (icao: string, role: "arr" | "dep", r: string) => {
    const next: M.ActiveRunways = JSON.parse(JSON.stringify(rw));
    const cur = (next[icao] = next[icao] || { arr: [], dep: [] })[role];
    const k = cur.indexOf(r);
    k >= 0 ? cur.splice(k, 1) : cur.push(r);
    setRwPick(next);
  };

  // ---------- playback ----------
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [sel, setSel] = useState(-1);
  const [showNotes, setShowNotes] = useState(false);
  // FULL: the tray takes the whole window. SEP: pairs of aircraft measured
  // on the scope, kept by callsign so they survive an edit of the scenario.
  const [full, setFull] = useState(false);
  const [measuring, setMeasuring] = useState(false);
  const [meas, setMeas] = useState<MS.MeasureState>(MS.NO_MEASURE);
  const keys = useMemo(
    () => MS.aircraftKeys((sim?.scn.aircraft || []).map((a: any) => a.callsign)),
    [sim],
  );
  const byKey = useMemo(() => new Map(keys.map((k, i) => [k, i] as [string, number])), [keys]);
  const pairs = useMemo(
    () =>
      !sim
        ? []
        : meas.pairs.map(([x, y]) => {
            const ia = byKey.get(x) ?? -1,
              ib = byKey.get(y) ?? -1;
            return {
              x,
              y,
              ia,
              ib,
              s: ia >= 0 && ib >= 0 ? MS.pairSeries(sim.tracks[ia], sim.tracks[ib]) : null,
            };
          }),
    [sim, meas.pairs, byKey],
  );
  const tRef = useRef(0);
  const dirty = useRef(true);
  const viewRef = useRef({ center: [46.6, 2.4], refLat: 46.6, zoom: 5 });
  const live = useRef<any>({});
  live.current = {
    sim,
    conflicts,
    load,
    feats,
    rw,
    rules,
    sel,
    playing,
    speed,
    flying,
    open,
    sep,
    full,
    measuring,
    meas,
    pairs,
    keys,
    byKey,
    mapsOpen,
  };
  useEffect(() => {
    dirty.current = true;
  });
  useEffect(() => {
    if (open) return;
    setPlaying(false);
    setFull(false);
    setMeasuring(false);
    setMeas((m) => (m.first === null ? m : { ...m, first: null }));
  }, [open]);
  // A pick left half-done does not outlive the tool being put down.
  useEffect(() => {
    if (!measuring) setMeas((m) => (m.first === null ? m : { ...m, first: null }));
  }, [measuring]);
  // Another scenario starts from the top with nothing selected; the same one
  // recomputed keeps the playhead (clamped) and the selection, by callsign.
  const prevSim = useRef<{ id: string; sim: Sim | null }>({ id: "", sim: null });
  useEffect(() => {
    const prev = prevSim.current;
    prevSim.current = { id: scnId, sim };
    if (!sim) return;
    if (prev.id !== scnId) {
      tRef.current = 0;
      setSel(-1);
      setMeas(MS.NO_MEASURE);
      return;
    }
    tRef.current = Math.min(tRef.current, sim.T);
    setMeas((m) =>
      MS.keepKnown(m, new Set(MS.aircraftKeys(sim.scn.aircraft.map((a: any) => a.callsign)))),
    );
    setSel((i) => {
      const cs = prev.sim?.scn.aircraft[i]?.callsign;
      return cs ? sim.scn.aircraft.findIndex((a: any) => a.callsign === cs) : -1;
    });
  }, [sim, scnId]);

  // ---------- canvases ----------
  const boxRef = useRef<HTMLDivElement>(null);
  // Its rows scroll inside the scope: the list never reaches past the
  // scope's bottom edge, however small the window — refit when the window or
  // the scope changes size (the strip below wraps when PLAY turns into PAUSE).
  const mapsRows = useRef<HTMLDivElement>(null);
  const [mapsRoom, setMapsRoom] = useState(420);
  useLayoutEffect(() => {
    if (!mapsOpen) return;
    const fit = () => {
      const box = boxRef.current?.getBoundingClientRect();
      const rows = mapsRows.current?.getBoundingClientRect();
      // (20 px: the list's own padding and border below the rows, and a little air)
      if (box && rows) setMapsRoom(Math.max(60, Math.min(420, box.bottom - rows.top - 20)));
    };
    fit();
    window.addEventListener("resize", fit);
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(fit);
    if (ro && boxRef.current) ro.observe(boxRef.current);
    return () => {
      window.removeEventListener("resize", fit);
      ro?.disconnect();
    };
  }, [mapsOpen, full]); // eslint-disable-line react-hooks/exhaustive-deps
  const cvRef = useRef<HTMLCanvasElement>(null);
  const tlRef = useRef<HTMLCanvasElement>(null);
  const seekRef = useRef<HTMLInputElement>(null);
  const clockRef = useRef<HTMLSpanElement>(null);
  const flyRef = useRef<HTMLSpanElement>(null);
  const size = useRef({ W: 0, H: 0, dpr: 1 });
  const hits = useRef<{ i: number; x: number; y: number }[]>([]);
  // SEP tool: where the pointer is over the scope, and the measured pairs'
  // labels as drawn (a click on one lets go of the pair).
  const mouse = useRef<{ x: number; y: number } | null>(null);
  const labels = useRef<{ x: number; y: number; w: number; h: number; a: string; b: string }[]>([]);
  // …and which of the spots around its line each label last took, so it does
  // not hop from side to side while the traffic moves.
  const spots = useRef(new Map<string, number>());

  const curView = () => {
    const { W, H } = size.current,
      v = viewRef.current;
    return M.view(W, H, v.center, v.refLat, v.zoom);
  };
  const syncBar = () => {
    const s = live.current.sim as Sim | null,
      t = tRef.current;
    if (seekRef.current) {
      seekRef.current.max = String(Math.ceil(s?.T || 0));
      seekRef.current.value = String(Math.round(t));
    }
    if (clockRef.current) clockRef.current.textContent = `T+${fmtT(t)} / ${fmtT(s?.T || 0)}`;
    let fly = 0;
    for (const tr of s?.tracks || []) if (tr.n && t >= tr.t0 && t <= E.onRouteEnd(tr)) fly++;
    if (flyRef.current) flyRef.current.textContent = s ? `${fly} flying` : "";
  };
  const seek = (t: number) => {
    tRef.current = Math.max(0, Math.min(live.current.sim?.T || 0, t));
    dirty.current = true;
  };

  // Returns whether the view was actually framed (false while the scope has
  // no size yet, or there is nothing to frame).
  const fitView = useCallback((): boolean => {
    const { W, H } = size.current;
    if (!W || !H) return false;
    let a = 90,
      b = 180,
      c = -90,
      d = -180,
      n = 0;
    const add = (lat: number, lon: number) => {
      if (!isFinite(lat) || !isFinite(lon)) return;
      a = Math.min(a, lat);
      c = Math.max(c, lat);
      b = Math.min(b, lon);
      d = Math.max(d, lon);
      n++;
    };
    const s = live.current.sim as Sim | null;
    if (s) {
      s.tracks.forEach((tr) => {
        for (let k = 0; k < tr.n; k += 20) add(tr.lat![k], tr.lon![k]);
      });
      s.scn.ils.forEach((l: any) => add(l.lat, l.lon));
    }
    if (!n) {
      // no traffic yet: frame the unit's own fixes and labels
      const la: number[] = [],
        lo: number[] = [];
      for (const f of live.current.feats as M.Feat[])
        if (f.g.type === "MultiPoint")
          for (const p of f.g.coordinates) {
            lo.push(p[0]);
            la.push(p[1]);
          }
      if (la.length > 8) {
        la.sort((x, y) => x - y);
        lo.sort((x, y) => x - y);
        const q = (arr: number[], f: number) => arr[Math.floor((arr.length - 1) * f)];
        add(q(la, 0.05), q(lo, 0.05));
        add(q(la, 0.95), q(lo, 0.95));
      }
    }
    if (!n) return false;
    const v = viewRef.current;
    v.center = [(a + c) / 2, (b + d) / 2];
    v.refLat = v.center[0];
    const wNM = Math.max((d - b) * 60 * Math.cos(v.refLat * D2R), 20),
      hNM = Math.max((c - a) * 60, 20);
    const need = Math.max(wNM / 0.85, (hNM / 0.85) * (W / H));
    v.zoom = Math.max(3, Math.min(12, 9 - Math.log2(need / (40 * (W / 1600)))));
    dirty.current = true;
    return true;
  }, []);

  // Frame the scenario when it (or the tray) first shows.
  // Once per scenario: a recompute of the same one keeps the user's view. A
  // framing that could not happen yet (the scope has no size) is not counted
  // as done — resize() tries again.
  const fittedFor = useRef("");
  const scnIdRef = useRef(scnId);
  scnIdRef.current = scnId;
  useEffect(() => {
    if (!open || !sim || fittedFor.current === scnId) return;
    const id = requestAnimationFrame(() => {
      if (fitView()) fittedFor.current = scnId;
    });
    return () => cancelAnimationFrame(id);
  }, [open, sim, scnId, fitView]);

  // ---------- drawing (drawIls / drawRoute / drawTraffic / drawTimeline) ----------
  const draw = () => {
    const cv = cvRef.current;
    if (!cv) return;
    if ((window.devicePixelRatio || 1) !== size.current.dpr) resize();
    const ctx = cv.getContext("2d");
    if (!ctx) return;
    const { dpr } = size.current;
    const L = live.current,
      s = L.sim as Sim | null,
      v = curView(),
      t = tRef.current;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    M.drawMap(
      ctx,
      v,
      L.feats,
      { runways: L.rw, owned: L.rules.sectors, others: new Set() },
      viewRef.current.zoom,
    );
    hits.current = [];
    if (s) {
      // ILS lines
      ctx.strokeStyle = "rgba(236,231,43,.75)";
      ctx.fillStyle = "rgba(236,231,43,.9)";
      ctx.lineWidth = 1;
      ctx.setLineDash([6, 4]);
      ctx.font = "11px Arial, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      for (const l of s.scn.ils) {
        if (!isFinite(l.lat) || !isFinite(l.course)) continue;
        const far = E.destPoint(l.lat, l.lon, (l.course + 180) % 360, 12);
        ctx.beginPath();
        ctx.moveTo(v.px(l.lon), v.py(l.lat));
        ctx.lineTo(v.px(far[1]), v.py(far[0]));
        ctx.stroke();
        const lab = E.destPoint(l.lat, l.lon, (l.course + 180) % 360, 13);
        ctx.fillText("ILS " + l.name, v.px(lab[1]), v.py(lab[0]));
      }
      ctx.setLineDash([]);
      // the selected aircraft's route
      const si = L.sel;
      if (si >= 0 && s.routes[si] && isFinite(s.scn.aircraft[si].lat)) {
        const a = s.scn.aircraft[si],
          r = s.routes[si];
        ctx.strokeStyle = "rgba(160,216,180,.9)";
        ctx.fillStyle = "rgb(160,216,180)";
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.moveTo(v.px(a.lon), v.py(a.lat));
        for (const p of r.pts) ctx.lineTo(v.px(p.lon), v.py(p.lat));
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.font = "11px Arial, sans-serif";
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        ctx.beginPath();
        ctx.arc(v.px(a.lon), v.py(a.lat), 3, 0, 6.2832);
        ctx.stroke();
        for (const p of r.pts) {
          const x = v.px(p.lon),
            y = v.py(p.lat);
          ctx.fillRect(x - 2, y - 2, 4, 4);
          ctx.fillText(p.name + (p.alt != null ? "/" + p.alt : ""), x + 6, y + 9);
        }
      }
      // traffic
      const { W, H } = size.current;
      ctx.font = "12px ui-monospace, Menlo, Consolas, monospace";
      ctx.textBaseline = "top";
      ctx.textAlign = "left";
      s.tracks.forEach((tr, i) => {
        const p = tr.n ? E.sample(tr, t) : null;
        if (!p) return;
        const x = v.px(p.lon),
          y = v.py(p.lat);
        if (x < -80 || x > W + 80 || y < -80 || y > H + 80) return;
        const a = s.scn.aircraft[i],
          isSel = i === si,
          col = isSel ? COL.sel : p.offRoute ? COL.off : COL[s.kinds[i]] || COL.ovf;
        ctx.fillStyle = col;
        ctx.strokeStyle = col;
        ctx.lineWidth = isSel ? 1.5 : 1;
        for (let k = 1; k <= 5; k++) {
          const q = E.sample(tr, t - k * 10);
          if (!q) break;
          ctx.globalAlpha = 0.75 - k * 0.11;
          ctx.fillRect(v.px(q.lon) - 1, v.py(q.lat) - 1, 2, 2);
        }
        ctx.globalAlpha = 1;
        const lead = E.destPoint(p.lat, p.lon, p.hdg, p.gs / 60);
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(v.px(lead[1]), v.py(lead[0]));
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(x, y - 5);
        ctx.lineTo(x + 5, y + 4);
        ctx.lineTo(x - 5, y + 4);
        ctx.closePath();
        ctx.stroke();
        const r = s.routes[i],
          next = r && p.wp < r.pts.length ? r.pts[p.wp].name : "";
        const trend = p.vs > 200 ? "↑" : p.vs < -200 ? "↓" : " ";
        const lines = [
          a.callsign,
          `${altStr(p.alt)}${trend} ${String(Math.round(p.gs / 10)).padStart(2, "0")}`,
          `${next} ${a.type}`.trim(),
        ];
        const tx = x + 14,
          ty = y - 30;
        ctx.globalAlpha = 0.6;
        ctx.beginPath();
        ctx.moveTo(x + 4, y - 4);
        ctx.lineTo(tx - 2, ty + 28);
        ctx.stroke();
        ctx.globalAlpha = 1;
        if (isSel) {
          ctx.fillStyle = "rgba(20,24,26,.75)";
          ctx.fillRect(tx - 3, ty - 2, 96, 44);
          ctx.fillStyle = col;
        }
        lines.forEach((ln, k) => ctx.fillText(ln, tx, ty + k * 13));
        hits.current.push({ i, x, y });
      });
      drawMeasures(ctx, v, s, t);
    } else labels.current = [];
    // the aircraft may have moved from under a pointer that did not
    const mp = mouse.current;
    if (mp && !drag.current?.moved) {
      const u = under(mp.x, mp.y);
      cv.style.cursor = u.label || u.ac >= 0 ? "pointer" : "";
    }
    drawTimeline();
    syncBar();
  };
  // SEP tool: a dotted line between the two aircraft of each measured pair
  // with the distance and level difference now, then what is coming on the
  // routes as written: the closest they get, or the loss of the minimum in
  // force and its worst. Amber: a loss is ahead. Red, and the word "lost": it
  // is lost now, at the 4 s sample SEPARATION counts on. Once a route has
  // ended nothing is judged.
  const drawMeasures = (ctx: CanvasRenderingContext2D, v: any, s: Sim, t: number) => {
    const L = live.current,
      { W, H } = size.current;
    const at = (i: number) => {
      const tr = s.tracks[i];
      return tr && tr.n ? E.sample(tr, t) : null;
    };
    labels.current = [];
    ctx.font = "11px ui-monospace, Menlo, Consolas, monospace";
    ctx.textBaseline = "top";
    ctx.textAlign = "left";
    ctx.lineWidth = 1;
    // what a label must not cover: every aircraft drawn — its symbol at any
    // price, its tag as far as possible
    const symbols = hits.current.map((h) => ({ x: h.x - 9, y: h.y - 9, w: 18, h: 18 })),
      tags = hits.current.map((h) => ({ x: h.x + 9, y: h.y - 34, w: 104, h: 46 }));
    const overlap = (x: number, y: number, w: number, h: number, r: any) =>
      Math.max(0, Math.min(x + w, r.x + r.w) - Math.max(x, r.x)) *
      Math.max(0, Math.min(y + h, r.y + r.h) - Math.max(y, r.y));
    const nmft = (c: { d: number; dAlt: number }) =>
      `${c.d.toFixed(1)} NM ${Math.round(c.dAlt)} ft`;
    const seen = new Set<string>(),
      // labels already placed this frame, where they really are (drawing
      // rounds them: costs must not jump with that pixel)
      placed: { x: number; y: number; w: number; h: number }[] = [];
    for (const p of L.pairs as any[]) {
      const pa = p.ia >= 0 ? at(p.ia) : null,
        pb = p.ib >= 0 ? at(p.ib) : null;
      if (!pa || !pb) continue;
      // past its route an aircraft is no longer counted, here as in SEPARATION
      const ended = t > E.onRouteEnd(s.tracks[p.ia]) || t > E.onRouteEnd(s.tracks[p.ib]),
        m = p.s && !ended ? MS.measureAt(p.s, t, { latSep: L.sep, vertSep: 1000 }) : null;
      const d = m ? m.d : E.distNM(pa.lat, pa.lon, pb.lat, pb.lon),
        dAlt = m ? m.dAlt : Math.abs(pa.alt - pb.alt);
      const lost = !!m && m.lost && !!m.loss,
        col = lost ? MEAS.lost : m && m.loss ? MEAS.ahead : MEAS.line;
      const x1 = v.px(pa.lon),
        y1 = v.py(pa.lat),
        x2 = v.px(pb.lon),
        y2 = v.py(pb.lat);
      ctx.strokeStyle = col;
      ctx.setLineDash([2, 3]);
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
      ctx.setLineDash([]);
      let l2 = ended ? "route ended" : "";
      if (m && m.loss) {
        // a loss: said in words as well as in colour, with the worst of it
        const w = m.loss.worst;
        l2 = !lost
          ? `loss in ${fmtT(m.loss.at - t)}, worst ${nmft(w)}`
          : w.t <= t || d <= w.d + 0.05
            ? "lost, worst now"
            : `lost, worst ${nmft(w)} in ${fmtT(w.t - t)}`;
      } else if (m && m.closest) {
        const c = m.closest;
        l2 = c.atEnd
          ? `${nmft(c)} at route end` + (c.t > t ? ` in ${fmtT(c.t - t)}` : "")
          : c.t <= t || d <= c.d + 0.05
            ? "closest now"
            : `min ${nmft(c)} in ${fmtT(c.t - t)}`;
      }
      // The lines of the label, wrapped to the scope when it is narrow.
      const lines: string[] = [];
      for (const text of [nmft({ d, dAlt }), l2]) {
        let line = "";
        for (const word of text ? text.split(" ") : []) {
          const next = line ? line + " " + word : word;
          if (line && ctx.measureText(next).width > W - 34) {
            lines.push(line);
            line = word;
          } else line = next;
        }
        if (line) lines.push(line);
      }
      // The label sits by the middle of the part of the line that is on the
      // scope, at the spot around it that covers the least traffic — never an
      // aircraft's symbol — and it keeps its spot until another is clearly
      // better.
      const seg = clipSegment(x1, y1, x2, y2, W, H);
      if (!seg) continue;
      const bw = Math.min(
          W - 4,
          Math.ceil(Math.max(...lines.map((ln) => ctx.measureText(ln).width))) + 24,
        ),
        bh = 5 + 13 * lines.length;
      // Spots: around the middle of the visible line first, then a third of
      // the way to either end, close by or a little further out.
      const cand: { x: number; y: number; cost: number }[] = [];
      for (const [f, far, offs] of [
        [0.5, 0, [8, 30, 56, 90]],
        [0.32, 60, [8, 30]],
        [0.68, 60, [8, 30]],
      ] as [number, number, number[]][]) {
        const ax = seg[0] + (seg[2] - seg[0]) * f,
          ay = seg[1] + (seg[3] - seg[1]) * f;
        for (const off of offs)
          for (const [cx, cy] of [
            [ax + off, ay + off],
            [ax + off, ay - off - bh],
            [ax - off - bw, ay + off],
            [ax - off - bw, ay - off - bh],
          ]) {
            const x = Math.max(2, Math.min(W - bw - 2, cx)),
              y = Math.max(2, Math.min(H - bh - 2, cy));
            let cost = far + off * 3;
            for (const r of symbols) if (overlap(x, y, bw, bh, r) > 0) cost += 1e6;
            for (const r of tags) cost += 1.5 * overlap(x, y, bw, bh, r);
            // another label under this one cannot be read at all
            for (const r of placed) cost += 8 * overlap(x, y, bw, bh, r);
            cand.push({ x, y, cost });
          }
      }
      const key = p.x + "|" + p.y;
      seen.add(key);
      let pick = spots.current.get(key) ?? -1,
        best = 0;
      for (let k = 1; k < cand.length; k++) if (cand[k].cost < cand[best].cost) best = k;
      // stay unless the spot is bad (on a symbol) or another is better by a
      // clear margin: a quarter of the label
      if (
        pick < 0 ||
        pick >= cand.length ||
        cand[pick].cost >= 1e6 ||
        cand[pick].cost > cand[best].cost + Math.max(600, (bw * bh) / 4)
      )
        pick = best;
      spots.current.set(key, pick);
      placed.push({ x: cand[pick].x, y: cand[pick].y, w: bw, h: bh });
      const bx = Math.round(cand[pick].x),
        by = Math.round(cand[pick].y);
      ctx.fillStyle = "rgba(20,24,26,.85)";
      ctx.fillRect(bx, by, bw, bh);
      ctx.strokeRect(bx + 0.5, by + 0.5, bw - 1, bh - 1);
      ctx.fillStyle = col;
      lines.forEach((ln, k) => ctx.fillText(ln, bx + 5, by + 3 + 13 * k));
      ctx.fillStyle = "#8a9296";
      ctx.fillText("×", bx + bw - 12, by + 3);
      labels.current.push({ x: bx, y: by, w: bw, h: bh, a: p.x, b: p.y });
    }
    for (const key of [...spots.current.keys()]) if (!seen.has(key)) spots.current.delete(key);
    // the pair being picked: a ring on the first aircraft, a ruler to the pointer
    const first = L.meas.first === null ? undefined : L.byKey.get(L.meas.first),
      pf = first === undefined ? null : at(first);
    if (pf) {
      const x = v.px(pf.lon),
        y = v.py(pf.lat),
        mp = mouse.current;
      ctx.strokeStyle = MEAS.line;
      ctx.beginPath();
      ctx.arc(x, y, 9, 0, 6.2832);
      ctx.stroke();
      if (mp) {
        const lon = (v.x0 + (mp.x - W / 2) / v.k) / D2R,
          lat = M.invMercY(v.y0 - (mp.y - H / 2) / v.k);
        ctx.setLineDash([2, 3]);
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(mp.x, mp.y);
        ctx.stroke();
        ctx.setLineDash([]);
        const txt = `${E.distNM(pf.lat, pf.lon, lat, lon).toFixed(1)} NM  ${String(
          Math.round(E.bearing(pf.lat, pf.lon, lat, lon)) % 360,
        ).padStart(3, "0")}°`;
        ctx.fillStyle = "rgba(20,24,26,.85)";
        ctx.fillRect(mp.x + 12, mp.y + 12, Math.ceil(ctx.measureText(txt).width) + 10, 18);
        ctx.fillStyle = MEAS.line;
        ctx.fillText(txt, mp.x + 17, mp.y + 15);
      }
    }
  };
  const drawTimeline = () => {
    const tl = tlRef.current;
    if (!tl) return;
    const tctx = tl.getContext("2d");
    if (!tctx) return;
    const { dpr } = size.current;
    const w = tl.clientWidth,
      h = tl.clientHeight;
    if (tl.width !== Math.round(w * dpr)) {
      tl.width = Math.round(w * dpr);
      tl.height = Math.round(h * dpr);
    }
    const L = live.current,
      s = L.sim as Sim | null;
    tctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    tctx.clearRect(0, 0, w, h);
    tctx.fillStyle = "#1f2326";
    tctx.fillRect(0, 0, w, h);
    if (!s || !s.T) return;
    const X = (t: number) => (t / s.T) * w,
      max = Math.max(1, ...L.load);
    tctx.fillStyle = "rgba(124,174,206,.45)";
    tctx.beginPath();
    tctx.moveTo(0, h);
    L.load.forEach((n: number, k: number) => {
      const y = h - 2 - (n / max) * (h - 12);
      tctx.lineTo(X(k * 60), y);
      tctx.lineTo(X(Math.min(s.T, (k + 1) * 60)), y);
    });
    tctx.lineTo(w, h);
    tctx.closePath();
    tctx.fill();
    tctx.fillStyle = "#d0d6d8";
    for (const tr of s.tracks) if (tr.n) tctx.fillRect(X(tr.t0), h - 4, 1, 4);
    tctx.fillStyle = "#dc3c28";
    for (const c of L.conflicts) tctx.fillRect(X(c.t1), 0, Math.max(2, X(c.t2) - X(c.t1)), 4);
    tctx.fillStyle = "#8a9296";
    tctx.font = "10px Arial, sans-serif";
    tctx.textBaseline = "top";
    tctx.textAlign = "left";
    tctx.fillText(`peak ${max}`, 4, 6);
    tctx.fillStyle = "#fff";
    tctx.fillRect(X(tRef.current) - 0.5, 0, 1, h);
  };
  const drawRef = useRef(draw);
  drawRef.current = draw;

  // Size the scope to its box, honouring devicePixelRatio — also when only
  // that changes (the window moved to another display): draw() checks it.
  const resize = () => {
    const box = boxRef.current,
      cv = cvRef.current;
    if (!box || !cv) return;
    const dpr = window.devicePixelRatio || 1,
      W = box.clientWidth,
      H = box.clientHeight;
    size.current = { W, H, dpr };
    cv.width = Math.round(W * dpr);
    cv.height = Math.round(H * dpr);
    dirty.current = true;
    const L = live.current;
    if (L.open && L.sim && fittedFor.current !== scnIdRef.current && fitView())
      fittedFor.current = scnIdRef.current;
  };
  const resizeRef = useRef(resize);
  resizeRef.current = resize;
  useEffect(() => {
    const box = boxRef.current,
      cv = cvRef.current;
    if (!box || !cv) return;
    const ro = new ResizeObserver(() => resizeRef.current());
    ro.observe(box);
    if (tlRef.current) ro.observe(tlRef.current);
    return () => ro.disconnect();
  }, []);

  // Animate only while open: advance by min(0.25 s, frame time) × speed.
  useEffect(() => {
    if (!open) return;
    let raf = 0,
      last = performance.now();
    const frame = (ts: number) => {
      const L = live.current;
      if (L.playing && L.sim) {
        tRef.current = Math.min(
          L.sim.T,
          tRef.current + Math.min(0.25, (ts - last) / 1000) * L.speed,
        );
        if (tRef.current >= L.sim.T) setPlaying(false);
        dirty.current = true;
      }
      last = ts;
      if (dirty.current) {
        dirty.current = false;
        drawRef.current();
      }
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [open]);

  // ---------- scope interaction: drag pans, wheel zooms, click selects ----------
  const drag = useRef<any>(null);
  const onPointerDown = (e: any) => {
    drag.current = {
      x: e.clientX,
      y: e.clientY,
      c: viewRef.current.center.slice(),
      moved: false,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  // What is under a point of the scope: the nearest aircraft within 18 px,
  // or a measured pair's label. An aircraft wins over a label lying near it —
  // except on the label's × (its top right corner), which lets go of the pair
  // unless an aircraft is right under the pointer. Of two labels one over the
  // other, the one drawn last (on top) is the one hit.
  const under = (x: number, y: number) => {
    let ac = -1,
      bd = 18 * 18;
    for (const h of hits.current) {
      const dd = (h.x - x) ** 2 + (h.y - y) ** 2;
      if (dd < bd) {
        bd = dd;
        ac = h.i;
      }
    }
    for (let k = labels.current.length - 1; k >= 0; k--) {
      const l = labels.current[k];
      if (x < l.x || x > l.x + l.w || y < l.y || y > l.y + l.h) continue;
      const onX = x >= l.x + l.w - 16 && y <= l.y + 16;
      if (ac < 0 || (onX && bd > 8 * 8)) return { label: l, ac: -1 };
      break;
    }
    return { label: undefined, ac };
  };
  const onPointerMove = (e: any) => {
    const d = drag.current;
    const r0 = e.currentTarget.getBoundingClientRect();
    mouse.current = { x: e.clientX - r0.left, y: e.clientY - r0.top };
    if (live.current.meas.first !== null) dirty.current = true;
    if (!d || !d.moved) {
      // not panning: the pointer shows what a click would take
      const u = under(mouse.current.x, mouse.current.y);
      e.currentTarget.style.cursor = u.label || u.ac >= 0 ? "pointer" : "";
    }
    if (!d) return;
    if (Math.abs(e.clientX - d.x) + Math.abs(e.clientY - d.y) > 4) d.moved = true;
    if (!d.moved) return;
    const v = curView();
    viewRef.current.center = [
      M.invMercY(M.mercY(d.c[0]) + (e.clientY - d.y) / v.k),
      d.c[1] - (e.clientX - d.x) / v.k / D2R,
    ];
    dirty.current = true;
  };
  const onPointerUp = (e: any) => {
    const d = drag.current;
    drag.current = null;
    if (!d || d.moved) return;
    const r = e.currentTarget.getBoundingClientRect(),
      u = under(e.clientX - r.left, e.clientY - r.top),
      L = live.current;
    // a measured pair's label: let go of the pair
    if (u.label) {
      const { a, b } = u.label;
      setMeas((m) => MS.dropPair(m, a, b));
      return;
    }
    // SEP on, Shift held, or a pair half picked: the click is for the tool
    if (L.measuring || e.shiftKey || L.meas.first !== null) {
      const key: string = u.ac >= 0 ? L.keys[u.ac] || "" : "";
      setMeas((m) =>
        key ? MS.pickForMeasure(m, key) : m.first === null ? m : { ...m, first: null },
      );
      return;
    }
    setSel(u.ac);
  };
  const onPointerLeave = () => {
    mouse.current = null;
    if (live.current.meas.first !== null) dirty.current = true;
  };
  useEffect(() => {
    const cv = cvRef.current;
    if (!cv) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = cv.getBoundingClientRect(),
        { W, H } = size.current,
        v = curView(),
        mx = e.clientX - r.left - W / 2,
        my = e.clientY - r.top - H / 2,
        lon = (v.x0 + mx / v.k) / D2R,
        lat = M.invMercY(v.y0 - my / v.k);
      const vr = viewRef.current;
      vr.zoom = Math.min(13, Math.max(3, vr.zoom - e.deltaY * 0.0015));
      const v2 = curView();
      vr.center = [M.invMercY(M.mercY(lat) + my / v2.k), lon - mx / v2.k / D2R];
      dirty.current = true;
    };
    cv.addEventListener("wheel", onWheel, { passive: false });
    return () => cv.removeEventListener("wheel", onWheel);
  }, []);
  const tlDrag = useRef(false);
  const tlSeek = (e: any) => {
    const r = e.currentTarget.getBoundingClientRect();
    seek(((e.clientX - r.left) / r.width) * (live.current.sim?.T || 0));
  };

  const togglePlay = () => {
    const s = live.current.sim;
    if (!s) return;
    if (!live.current.playing && tRef.current >= s.T) tRef.current = 0;
    setPlaying((p) => !p);
  };
  const pick = (i: number, jump: boolean) => {
    setSel(i);
    const tr = sim?.tracks[i];
    if (jump && tr && tr.n && (tRef.current < tr.t0 || tRef.current > tr.t0 + tr.n * tr.dt))
      seek(tr.t0 + 2);
  };

  // Keys, only while open and not typing: Space plays, ←/→ 30 s (5 min with
  // Shift), 1–5 set the speed. Ctrl/Cmd shortcuts and Escape stay the deck's.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (document.querySelector('[aria-modal="true"]')) return; // a dialog has the keys
      const tg = e.target as HTMLElement;
      // The tray's own time slider keeps the keys (its native 1 s arrow
      // step is replaced by the tray's 30 s / 5 min).
      if (tg?.closest?.("input,select,textarea") && tg !== seekRef.current) return;
      // …and a row of the MAPS list its Space: it is a checkbox.
      if (e.code === "Space" && tg?.closest?.('[role="checkbox"]')) return;
      if (e.code === "Space") {
        e.preventDefault();
        togglePlay();
      } else if (e.code === "ArrowRight") {
        e.preventDefault();
        seek(tRef.current + (e.shiftKey ? 300 : 30));
      } else if (e.code === "ArrowLeft") {
        e.preventDefault();
        seek(tRef.current - (e.shiftKey ? 300 : 30));
      } else if (
        // The digit row by position (AZERTY needs Shift for the digits), the
        // keypad only while it types digits: with NumLock off its 4 is ←.
        /^Digit[1-5]$/.test(e.code) ||
        (/^Numpad[1-5]$/.test(e.code) && /^[1-5]$/.test(e.key))
      )
        setSpeed(SPEEDS[+e.code.slice(-1) - 1]);
      // By the letter typed, so AZERTY and QWERTY agree.
      else if (e.shiftKey || e.repeat) return;
      else if (e.key.toLowerCase() === "f") setFull((x) => !x);
      else if (e.key.toLowerCase() === "m") setMeasuring((x) => !x);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  // Escape steps back before the deck closes the tray: first the MAPS menu,
  // then a pick left half-done, then the full window. Ahead of the deck's own listener
  // (capture), and never over a dialog or the rail's open menu.
  useEffect(() => {
    if (!open) return;
    const onEsc = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || document.querySelector('[aria-modal="true"], .sr-menu')) return;
      const L = live.current;
      if (L.mapsOpen) {
        // (the focus goes back to the key when it was in the list that goes)
        const key = mapsBox.current?.querySelector("button");
        if (mapsBox.current?.contains(document.activeElement)) key?.focus();
        setMapsOpen(false);
      } else if (L.meas.first !== null) setMeas((m) => ({ ...m, first: null }));
      else if (L.full) setFull(false);
      else return;
      e.stopImmediatePropagation();
    };
    window.addEventListener("keydown", onEsc, true);
    return () => window.removeEventListener("keydown", onEsc, true);
  }, [open]);
  // The full window covers the rail, the output pane and the dock. When the
  // focus goes to something under it (Ctrl+E opening the name plate, Tab
  // walking on), the tray steps back so what has the keyboard is in sight.
  const trayRef = useRef<HTMLDivElement>(null);
  // MEASURE sits under CHECKS, which can be long: bring it into view when the
  // tool is taken up and when a pair is added.
  const measRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (open && (measuring || meas.pairs.length))
      measRef.current?.scrollIntoView({ block: "nearest" });
  }, [open, measuring, meas.pairs.length]);
  useEffect(() => {
    if (!open || !full) return;
    // Going full with the focus left on a control now covered (the dock's
    // PREVIEW key): bring it into the tray, or the window coming back from
    // another application would count as the focus going under it.
    const root = trayRef.current,
      trayEl = root?.closest(".dk-tray");
    if (root && trayEl && !trayEl.contains(document.activeElement)) root.focus();
    const onFocus = (e: FocusEvent) => {
      const tg = e.target as HTMLElement | null,
        tray = trayRef.current?.closest(".dk-tray");
      if (!tg || !tray || tray.contains(tg)) return;
      if (tg.closest?.('[aria-modal="true"]') || document.querySelector('[aria-modal="true"]'))
        return;
      setFull(false);
    };
    document.addEventListener("focusin", onFocus);
    return () => document.removeEventListener("focusin", onFocus);
  }, [open, full]);

  // ---------- panels ----------
  const order: Record<string, number> = { error: 0, warn: 1, info: 2 };
  const issues = (sim?.issues || []).slice().sort((x, y) => order[x.level] - order[y.level]);
  const nErr = issues.filter((i) => i.level === "error").length,
    nWarn = issues.filter((i) => i.level === "warn").length,
    nInfo = issues.length - nErr - nWarn;
  const a = sim && sel >= 0 ? sim.scn.aircraft[sel] : null,
    r = sim && sel >= 0 ? sim.routes[sel] : null;
  // Unresolved points of the selected route: real faults, and the route's
  // tail beyond the sector file (see sim/checks.ts).
  const selSplit = (sim && sel >= 0 && sim.splits[sel]) || { head: [], tail: [] };
  const kv = (k: string, v: any) => (
    <div className="flex gap-2">
      <span className="w-[86px] flex-none text-tx7">{k}</span>
      <span className="text-tx2 min-w-0 break-words">{v}</span>
    </div>
  );

  return (
    <Tray
      open={open}
      title="PREVIEW"
      onDone={close}
      headExtra={
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1.5 ml-1.5 min-w-0">
          <span className="flex items-center gap-2 min-w-0 flex-[1_1_250px]">
            <select
              value={picked}
              onChange={(e) =>
                setUnitPick(e.target.value ? { id: scnId, label: e.target.value } : null)
              }
              disabled={!maps.units.length}
              className={`${INPUT} w-[170px] min-w-[112px] shrink`}
              title="CoFrance map unit — taken from the scenario; choose another to override"
            >
              <option value="">
                {maps.units.length ? `auto · ${autoPick?.label || ""}` : "no maps"}
              </option>
              {maps.units.map((u) => (
                <option key={u.label} value={u.label}>
                  {u.label}
                </option>
              ))}
            </select>
            <span className="relative min-w-0 flex">
              <button
                onClick={() => {
                  if (!rwIcaos.length) return;
                  setMapsOpen(false);
                  setRwOpen((o) => !o);
                }}
                disabled={!rwIcaos.length}
                className="font-mono text-[10.5px] text-tx5 hover:text-tx2 truncate min-w-0 max-w-[300px] text-left"
                title="Runways in use, from the scenario's ILS lines — click to change"
                data-preview-rwy
              >
                {rwSummary}
              </button>
              {rwOpen && (
                <div className="absolute left-0 top-full mt-1.5 z-10 bg-panel border border-bd3 rounded-lg p-2.5 flex flex-col gap-1.5 shadow-[0_12px_30px_rgb(0_0_0/0.4)]">
                  {rwIcaos.map((icao) =>
                    (["arr", "dep"] as const).map((role) => {
                      const list = [...rules.rw[icao][role]].sort();
                      if (!list.length) return null;
                      return (
                        <div key={icao + role} className="flex items-center gap-1.5">
                          <span className={`${HEAD} w-[78px]`}>
                            {icao} {role === "arr" ? "LANDING" : "DEPARTING"}
                          </span>
                          {list.map((rn) => (
                            <Latch
                              key={rn}
                              on={(rw[icao]?.[role] || []).includes(rn)}
                              onClick={() => toggleRw(icao, role, rn)}
                            >
                              {rn}
                            </Latch>
                          ))}
                        </div>
                      );
                    }),
                  )}
                </div>
              )}
            </span>
          </span>
          <span className="flex items-center gap-2 flex-none">
            <DeckKey
              size="sm"
              className="flex-none"
              onClick={fitView}
              title="Frame the whole scenario"
            >
              FIT
            </DeckKey>
            <Latch
              on={measuring}
              onClick={() => setMeasuring((x) => !x)}
              title="Measure between two aircraft: click one, then the other (M). Shift+click does the same without it."
              className="flex-none"
            >
              SEP
            </Latch>
            <Latch
              on={full}
              onClick={() => setFull((x) => !x)}
              title="Use the whole window (F). Escape comes back."
              className="flex-none"
            >
              FULL
            </Latch>
          </span>
        </span>
      }
      full={full}
    >
      <div
        ref={trayRef}
        tabIndex={-1}
        className="h-full flex flex-col min-h-0 outline-none"
        data-preview
      >
        <div className="flex-1 min-h-0 flex">
          {/* scope */}
          <div ref={boxRef} className="relative flex-1 min-w-0" style={{ background: M.SCOPE_BG }}>
            <canvas
              ref={cvRef}
              className="absolute inset-0 w-full h-full cursor-crosshair"
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
              onPointerCancel={() => (drag.current = null)}
              onPointerLeave={onPointerLeave}
              data-preview-scope
            />
            {maps.status !== "ready" && (
              <div className="absolute left-3 top-2.5 font-mono text-[10.5px] text-[#c9cfd2] pointer-events-none">
                {maps.status === "offline"
                  ? "CoFrance maps unreachable — traffic only"
                  : "Loading CoFrance maps…"}
              </div>
            )}
            {/* MAPS, in the scope's corner: there whatever the width of the header */}
            {layers.length > 0 && (
              <span
                ref={mapsBox}
                className="absolute left-2.5 top-2.5 z-10 flex"
                data-preview-maps-key
              >
                <DeckKey
                  size="sm"
                  className="flex-none"
                  onClick={() => {
                    setRwOpen(false);
                    setMapsOpen((o) => !o);
                  }}
                  badge={`${shown.size}/${layers.length}`}
                  title="Maps of this unit: switch on or off what the replay draws"
                  expanded={mapsOpen}
                >
                  MAPS
                </DeckKey>
                {mapsOpen && unit && (
                  <div
                    className="absolute left-0 top-full mt-1.5 z-10 w-[330px] max-w-[calc(100vw-24px)] bg-panel border border-bd3 rounded-lg p-2.5 flex flex-col gap-1.5 shadow-[0_12px_30px_rgb(0_0_0/0.4)]"
                    role="group"
                    aria-label={`Maps of ${unit.label}`}
                    data-preview-maps
                  >
                    <div className="flex items-center gap-1.5">
                      <span className={`${HEAD} truncate min-w-0`} title={unit.label}>
                        {unit.label}
                      </span>
                      <span className="flex-1" />
                      <DeckKey
                        size="sm"
                        className="flex-none"
                        onClick={() =>
                          switchMaps(
                            layers.map((l) => l.path),
                            true,
                          )
                        }
                        disabled={shown.size === layers.length}
                        title="Show every map of this unit"
                      >
                        ALL
                      </DeckKey>
                      <DeckKey
                        size="sm"
                        className="flex-none"
                        onClick={() =>
                          switchMaps(
                            layers.map((l) => l.path),
                            false,
                          )
                        }
                        disabled={!shown.size}
                        title="Hide every map: traffic only"
                      >
                        NONE
                      </DeckKey>
                      <DeckKey
                        size="sm"
                        className="flex-none"
                        onClick={() => switchMaps([], null)}
                        disabled={layers.every((l) => shown.has(l.path) === l.on)}
                        title="Back to the maps this unit shows by default"
                      >
                        DEFAULT
                      </DeckKey>
                    </div>
                    <div
                      ref={mapsRows}
                      className="flex flex-col overflow-y-auto -mx-1"
                      style={{ maxHeight: mapsRoom }}
                    >
                      {layers.map((l) => {
                        const on = shown.has(l.path);
                        // (once THIS unit's maps have been fetched, one that is not there never came)
                        const missing = fetched === layers && !M.mapFile(l.path);
                        return (
                          <button
                            key={l.path}
                            role="checkbox"
                            aria-checked={on}
                            // (a mouse press leaves the focus where it was: Space then
                            // still plays; a row reached with Tab takes its Space)
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => switchMaps([l.path], !on)}
                            className="flex items-center gap-2 px-1.5 py-1 rounded hover:bg-inset text-left font-mono text-[11px] leading-snug"
                            title={
                              on === l.on ? undefined : `By default ${l.on ? "shown" : "hidden"}`
                            }
                            data-map={l.path}
                          >
                            <span
                              className={`w-3 flex-none text-center ${on ? "text-cy-fg" : "text-tx8"}`}
                            >
                              {on ? "✓" : "·"}
                            </span>
                            <span className={`min-w-0 break-words ${on ? "text-tx2" : "text-tx6"}`}>
                              {M.layerLabel(l.name)}
                            </span>
                            {missing && (
                              <span className="ml-auto flex-none text-tx8 text-[10px]">
                                not available
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </span>
            )}
          </div>
          {/* right column */}
          <div className="w-[280px] max-w-[48%] flex-none border-l border-bd1 bg-panel overflow-y-auto text-[11px] font-mono">
            {sim?.noNav && (
              <div className="px-3 py-2 border-b border-bd1 text-am-fg" data-preview-nonav>
                ! Load navdata in SETUP to resolve routes
              </div>
            )}
            <section className="px-3 pt-2.5 pb-2 border-b border-bd1" data-preview-checks>
              <div className="flex items-center gap-2 mb-1.5">
                <span className={HEAD}>CHECKS</span>
                <span className="text-tx7 text-[10px]">
                  {nErr} error{nErr === 1 ? "" : "s"} · {nWarn} warning{nWarn === 1 ? "" : "s"}
                </span>
                <span className="flex-1" />
                {nInfo > 0 && (
                  <Latch on={showNotes} onClick={() => setShowNotes((x) => !x)}>
                    NOTES {nInfo}
                  </Latch>
                )}
              </div>
              <div className="flex flex-col gap-0.5">
                {issues
                  .filter((i) => i.level !== "info" || showNotes)
                  .map((i, k) => (
                    <button
                      key={k}
                      onClick={() => i.idx >= 0 && pick(i.idx, true)}
                      className="text-left px-1.5 py-1 rounded hover:bg-inset leading-snug"
                      data-level={i.level}
                    >
                      <span className={i.level === "info" ? "text-tx7" : "text-am-fg"}>
                        {i.level === "error" ? "×" : i.level === "warn" ? "!" : "·"}
                      </span>{" "}
                      <b className="text-tx2">{i.cs || "File"}</b>{" "}
                      <span className="text-tx5">{i.msg}</span>
                    </button>
                  ))}
                {sim && !issues.some((i) => i.level !== "info" || showNotes) && (
                  <div className="text-tx7 px-1.5 py-1">
                    {nInfo > 0
                      ? `No errors or warnings. ${nInfo} note${nInfo === 1 ? "" : "s"} behind NOTES.`
                      : "Nothing found."}
                  </div>
                )}
              </div>
            </section>
            {(measuring || pairs.length > 0 || meas.first !== null) && (
              <section
                ref={measRef}
                className="px-3 pt-2.5 pb-2 border-b border-bd1"
                data-preview-measure
              >
                <div className="flex items-center gap-1.5 mb-1.5">
                  <span className={HEAD}>MEASURE</span>
                  <span className="text-tx7 text-[10px]">on the routes as written</span>
                </div>
                <div className="flex flex-col gap-0.5">
                  {pairs.map((p) => {
                    // a pair that loses the minimum in force: the worst of
                    // it, as SEPARATION lists it; else the closest approach
                    const w = p.s ? MS.worstLoss(p.s, sep, 1000) : null,
                      c = w || (p.s ? MS.closestEver(p.s) : null);
                    return (
                      <div
                        key={p.x + "|" + p.y}
                        className="flex items-start rounded hover:bg-inset"
                      >
                        <button
                          onClick={() => {
                            if (c) seek(c.t);
                            setSel(p.ia);
                          }}
                          className="flex-1 min-w-0 text-left px-1.5 py-1 flex flex-col"
                          title={
                            w
                              ? "Jump to the worst of the loss"
                              : "Jump to the moment the two are closest"
                          }
                        >
                          <b className="text-tx2 truncate">
                            {MS.callsignOf(p.x)} / {MS.callsignOf(p.y)}
                          </b>
                          {c ? (
                            <span className="flex gap-2">
                              <span
                                className={`whitespace-nowrap ${w ? "text-am-fg" : "text-tx5"}`}
                              >
                                {w ? "loss" : c.atEnd ? "route end" : "closest"} {c.d.toFixed(1)} NM{" "}
                                {Math.round(c.dAlt)} ft
                              </span>
                              <span className="flex-1" />
                              <span className="text-tx7">T+{fmtT(c.t)}</span>
                            </span>
                          ) : (
                            <span className="text-tx7">never on their routes together</span>
                          )}
                        </button>
                        <button
                          onClick={() => setMeas((m) => MS.dropPair(m, p.x, p.y))}
                          className="flex-none px-1.5 py-1 text-tx7 hover:text-tx2"
                          title="Stop measuring this pair"
                          aria-label={`Stop measuring ${MS.callsignOf(p.x)} and ${MS.callsignOf(p.y)}`}
                        >
                          ×
                        </button>
                      </div>
                    );
                  })}
                  <div className="text-tx7 px-1.5 py-1">
                    {meas.first !== null
                      ? `${MS.callsignOf(meas.first)}: click the second aircraft.`
                      : pairs.length >= MS.MAX_PAIRS
                        ? `${MS.MAX_PAIRS} pairs at most: the next one replaces the oldest.`
                        : measuring
                          ? "Click an aircraft, then another."
                          : "Shift+click two aircraft to measure another pair."}
                  </div>
                </div>
              </section>
            )}
            <section className="px-3 pt-2.5 pb-2 border-b border-bd1" data-preview-sep>
              <div className="flex items-center gap-1.5 mb-1.5">
                <span className={HEAD}>SEPARATION</span>
                <span className="text-tx7 text-[10px]">{conflicts.length} lost</span>
                <span className="flex-1" />
                <Latch on={sep === 3} onClick={() => setSep(3)} title="3 NM or 1000 ft">
                  3 NM
                </Latch>
                <Latch on={sep === 5} onClick={() => setSep(5)} title="5 NM or 1000 ft">
                  5 NM
                </Latch>
              </div>
              <div className="flex flex-col gap-0.5">
                {sim &&
                  conflicts.slice(0, 200).map((c: any, k: number) => (
                    <button
                      key={k}
                      onClick={() => {
                        seek(c.tMin);
                        setSel(c.a);
                      }}
                      className="text-left px-1.5 py-1 rounded hover:bg-inset flex gap-2"
                    >
                      <b className="text-tx2 truncate">
                        {sim.scn.aircraft[c.a].callsign} / {sim.scn.aircraft[c.b].callsign}
                      </b>
                      <span className="text-am-fg whitespace-nowrap">
                        {c.minD.toFixed(1)} NM {Math.round(c.dAlt)} ft
                      </span>
                      <span className="flex-1" />
                      <span className="text-tx7">T+{fmtT(c.t1)}</span>
                    </button>
                  ))}
                {sim && conflicts.length > 200 && (
                  <div className="text-tx7 px-1.5 py-1">
                    +{conflicts.length - 200} more not listed.
                  </div>
                )}
                {sim && !conflicts.length && (
                  <div className="text-tx7 px-1.5 py-1">None on the routes as written.</div>
                )}
              </div>
            </section>
            <section className="px-3 pt-2.5 pb-3 flex flex-col gap-1" data-preview-selected>
              <span className={`${HEAD} mb-0.5`}>SELECTED</span>
              {!a || !r ? (
                <div className="text-tx7">Click an aircraft on the scope or in a list.</div>
              ) : (
                <>
                  <div className="text-tx1 font-semibold">
                    {a.callsign} {a.type} {a.origin || "?"} → {a.dest || "?"}
                  </div>
                  {kv(
                    "Starts",
                    `T+${fmtT(a.start * 60)} at ${Math.round(a.alt)} ft, heading ${
                      isFinite(a.hdg) ? Math.round(a.hdg) + "°" : "not set"
                    }`,
                  )}
                  {kv(
                    "Flies",
                    r.pts.map((p: any) => p.name + (p.alt != null ? "/" + p.alt : "")).join(" ") ||
                      "straight ahead",
                  )}
                  {a.routeFromFp && kv("Route source", "flight plan route (no $ROUTE given)")}
                  {a.reqAlt && kv("REQALT", `${a.reqAlt.fix} at ${a.reqAlt.alt} ft`)}
                  {selSplit.head.length > 0 &&
                    kv(
                      "Not resolved",
                      <span className="text-am-fg">
                        {selSplit.head.map((u: any) => u.name).join(" ")}
                      </span>,
                    )}
                  {selSplit.tail.length > 0 &&
                    kv(
                      r.pts.length ? "Beyond the file" : "Not resolved",
                      <span className={r.pts.length ? "" : "text-am-fg"}>
                        {selSplit.tail.map((u: any) => u.name).join(" ")}
                      </span>,
                    )}
                  {r.skipped.length > 0 &&
                    kv("Skipped", r.skipped.map((u: any) => u.name).join(" "))}
                  {kv("Pseudo-pilot", a.pseudo || "none")}
                </>
              )}
            </section>
          </div>
        </div>
        {/* bottom strip */}
        <div className="flex-none flex flex-wrap items-center gap-x-2.5 gap-y-1.5 px-4 py-2 border-t border-bd1 bg-inset">
          <DeckKey size="sm" onClick={togglePlay} title="Play / pause (Space)">
            {playing ? "PAUSE" : "PLAY"}
          </DeckKey>
          <span
            ref={clockRef}
            className="font-mono text-[11px] text-tx2 w-[118px] flex-none"
            data-preview-clock
          >
            T+00:00 / 00:00
          </span>
          <div className="flex-1 min-w-[120px] flex flex-col gap-1">
            <canvas
              ref={tlRef}
              className="w-full h-[26px] rounded cursor-pointer"
              onPointerDown={(e) => {
                tlDrag.current = true;
                e.currentTarget.setPointerCapture(e.pointerId);
                tlSeek(e);
              }}
              onPointerMove={(e) => tlDrag.current && tlSeek(e)}
              onPointerUp={() => (tlDrag.current = false)}
              data-preview-timeline
            />
            <input
              ref={seekRef}
              type="range"
              min={0}
              defaultValue={0}
              onInput={(e: any) => seek(+e.target.value)}
              className="w-full accent-cy-fg"
              aria-label="Scenario time"
              data-preview-seek
            />
          </div>
          <span className="flex items-center gap-1 flex-none">
            {SPEEDS.map((x, k) => (
              <Latch
                key={x}
                on={speed === x}
                onClick={() => setSpeed(x)}
                title={`×${x} (key ${k + 1})`}
              >
                ×{x}
              </Latch>
            ))}
          </span>
          <span
            ref={flyRef}
            className="font-mono text-[10.5px] text-tx6 w-[64px] text-right flex-none"
          />
        </div>
      </div>
    </Tray>
  );
}
