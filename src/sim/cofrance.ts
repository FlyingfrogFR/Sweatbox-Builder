// cofrance.ts — the French vACC radar background (CoFrance-v2 GeoJSON maps)
// for the PREVIEW tray: map loading, unit / layer / runway configuration and
// canvas drawing. Ported from the standalone scenario tester's app.js; the
// functions keep their names and logic, with the page's global state passed
// in explicitly.
//
// Format rules (CoFrance-Config-Files wiki): `z-index` default 4, lowest
// first; polygons use `fillStyle` (default 65,65,65) plus a `lineStyle`
// outline if present; lines use `lineStyle` (width truncated, minimum 1,
// default 54,54,54, optional `dashArray`); MultiPoint draws `pointStyle.type`
// and/or `textStyle.text` at each coordinate; a bare Point draws nothing;
// `zoomin` / `zoomout` on file or feature (zoom 9 ≈ 40 NM across, each level
// doubles); `activation` with activeRunways / unactiveRunway /
// sectorOwnedByMe / sectorOwnedByOthers; text in braces is stripped.
//
// Maps are fetched through httpFetch (native in Tauri) and cached in memory
// for the session — never written to localStorage (quota) or to disk, and
// never added to the repository.
import { httpFetch } from "../net/http";

export const RAW = "https://raw.githubusercontent.com/vaccfr/CoFrance-v2/main/";
const D2R = Math.PI / 180;
export const mercY = (lat: number) => Math.log(Math.tan(Math.PI / 4 + (lat * D2R) / 2));
export const invMercY = (y: number) => (2 * Math.atan(Math.exp(y)) - Math.PI / 2) / D2R;
export const rgb = (c: any, a?: number, d?: number[]) => {
  c = Array.isArray(c) && c.length === 3 ? c : d;
  return `rgba(${c[0]},${c[1]},${c[2]},${a == null ? 1 : a})`;
};
export const SCOPE_BG = "rgb(67,74,79)";

export interface MapUnit {
  acc: string;
  key: string;
  label: string;
  files: { name: string; path: string }[];
}
export interface MapLayer {
  name: string;
  path: string;
  on: boolean;
}
export interface MapFile {
  features: { p: any; g: any; bb?: number[] }[];
  zoomin?: number;
  zoomout?: number;
}
export interface MapRules {
  rw: Record<string, { arr: Set<string>; dep: Set<string> }>;
  sectors: Set<string>;
}
export type ActiveRunways = Record<string, { arr: string[]; dep: string[] }>;

// ---------- loading (session cache) ----------
let manifest: any = null;
const FILES = new Map<string, MapFile>();

/** The CoFrance manifest; throws when unreachable so the caller can retry. */
export async function loadManifest(): Promise<any> {
  if (manifest) return manifest;
  // Give up after 4 s, as the prototype did: a black-holed network then reads
  // "unreachable" and the next open retries, instead of "Loading…" for good.
  const ac = new AbortController(),
    timer = setTimeout(() => ac.abort(), 4000);
  try {
    const r = await httpFetch(RAW + "maps/manifest.json", { signal: ac.signal });
    if (!r.ok) throw new Error(`CoFrance manifest ${r.status}`);
    manifest = await r.json();
    return manifest;
  } finally {
    clearTimeout(timer);
  }
}
/** Fetch the layers not yet cached. A layer that fails is simply missing. */
export async function loadLayers(paths: string[]) {
  await Promise.all(
    paths
      .filter((p) => !FILES.has(p))
      .map(async (p) => {
        try {
          const r = await httpFetch(
            RAW + "maps/" + p.split("/").map(encodeURIComponent).join("/") + ".geojson",
          );
          if (r.ok) FILES.set(p, toInternal(await r.json()));
        } catch {
          /* missing layer: drawn without it */
        }
      }),
  );
}
export const mapFile = (path: string) => FILES.get(path);

// ---------- map layers ----------
export function buildUnits(m: any): MapUnit[] {
  const out: MapUnit[] = [];
  for (const acc in m) {
    if (acc.startsWith("$") || acc === "version" || Array.isArray(m[acc])) continue;
    for (const u in m[acc])
      out.push({
        acc,
        key: u,
        label: u === "_maps" ? `${acc} · ACC maps` : `${acc} · ${u}`,
        files: m[acc][u].map((n: string) => ({
          name: n,
          path: u === "_maps" ? `${acc}/${n}` : `${acc}/${u}/${n}`,
        })),
      });
  }
  out.sort((a, b) => a.label.localeCompare(b.label));
  return out;
}
export const ON =
  /^0_|_TMA$|Procedures|FIX_Names|Navaids?_Names|Points_FRA|Points_Arrivals|Adjacent|Significant/;
export const OFF = /Deleg|VFR|Night|Satellite|CDO|Trackmiles|Fake/;
export function bbox(g: any) {
  let a = 1e9,
    b = 1e9,
    c = -1e9,
    d = -1e9;
  const walk = (x: any) => {
    if (typeof x[0] === "number") {
      if (x[0] < a) a = x[0];
      if (x[0] > c) c = x[0];
      if (x[1] < b) b = x[1];
      if (x[1] > d) d = x[1];
    } else x.forEach(walk);
  };
  walk(g.coordinates);
  return [a, b, c, d];
}
export function toInternal(geojson: any): MapFile {
  const f: MapFile["features"] = [];
  for (const ft of geojson.features || []) {
    const g = ft.geometry;
    if (!g || g.type === "Point") continue;
    f.push({ p: ft.properties || {}, g });
  }
  return { features: f, zoomin: geojson.zoomin, zoomout: geojson.zoomout };
}
/** The layers of a unit with their default on/off (selectUnit in app.js). */
export function layersFor(u: MapUnit): MapLayer[] {
  return [{ name: "Coastlines", path: "LFXX/Coastlines", on: true }].concat(
    u.files.map((f) => ({
      name: f.name,
      path: f.path,
      on: u.key === "_maps" ? !OFF.test(f.name) : ON.test(f.name) && !OFF.test(f.name),
    })),
  );
}
// ---------- the user's choice of maps (PREVIEW's MAPS menu) ----------
// Each map of a unit can be switched on or off. Only what differs from the
// default is kept, per unit: a map CoFrance adds later comes up as its default
// says, and DEFAULT is simply "nothing kept". Runway and sector rules are
// read from every map of the unit, shown or not (collectRules), so switching
// a map off never changes which runway-dependent parts of the others show.

/** One unit's choice: map path -> shown, for the maps that are not as by default. */
export type LayerPick = Record<string, boolean>;
export const unitId = (u: MapUnit) => `${u.acc}/${u.key}`;
/** A map's name as the menu shows it. */
export const layerLabel = (name: string) => name.replace(/_/g, " ");

/** The paths of the maps to draw: the default, unless the user chose otherwise. */
export function shownLayers(layers: MapLayer[], pick?: LayerPick | null): Set<string> {
  const on = new Set<string>();
  for (const l of layers)
    if (pick && typeof pick[l.path] === "boolean" ? pick[l.path] : l.on) on.add(l.path);
  return on;
}

/** The choice after these maps are switched to `on`. Whatever says what the
 *  default says is dropped, and so is a map the unit does not have (any more). */
export function switchLayers(
  layers: MapLayer[],
  pick: LayerPick | null | undefined,
  paths: string[],
  on: boolean,
): LayerPick {
  const now = shownLayers(layers, pick);
  const want = new Set(paths);
  const next: LayerPick = {};
  for (const l of layers) {
    const v = want.has(l.path) ? on : now.has(l.path);
    if (v !== l.on) next[l.path] = v;
  }
  return next;
}

/** The MAPS choice as the tray last made it. Kept here too so that FREE SPACE
 *  (STORAGE FULL) can store it when the tray's own write was refused. */
export const mapsChoice: { now: Record<string, LayerPick> | null } = { now: null };

/** Every unit's choice as read back from storage: unit -> path -> true / false,
 *  and nothing else (anything can be in there). */
export function readPicks(raw: unknown): Record<string, LayerPick> {
  const out: Record<string, LayerPick> = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [u, pick] of Object.entries(raw as Record<string, unknown>)) {
    if (!pick || typeof pick !== "object" || Array.isArray(pick)) continue;
    const clean: LayerPick = {};
    for (const [path, v] of Object.entries(pick as Record<string, unknown>))
      if (typeof v === "boolean") clean[path] = v;
    if (Object.keys(clean).length) out[u] = clean;
  }
  return out;
}

export function collectRules(layers: MapLayer[]): MapRules {
  const rw: MapRules["rw"] = {},
    sectors = new Set<string>();
  for (const l of layers) {
    const m = FILES.get(l.path);
    if (!m) continue;
    for (const f of m.features) {
      const a = f.p.activation;
      if (!a) continue;
      for (const k of ["activeRunways", "unactiveRunway", "unactiveRunways"])
        for (const icao in a[k] || {})
          for (const role of ["arr", "dep"] as const)
            for (const r of a[k][icao][role] || []) {
              rw[icao] = rw[icao] || { arr: new Set(), dep: new Set() };
              rw[icao][role].add(r);
            }
      for (const k of ["sectorOwnedByMe", "sectorOwnedByOthers"])
        for (const e of a[k] || []) e.split("+").forEach((s: string) => sectors.add(s));
    }
  }
  return { rw, sectors };
}
/** Runway configuration inferred from the scenario's ILS lines. */
export function deriveRunways(rules: MapRules, ils: any[]): ActiveRunways {
  const names = (ils || []).map((l) => String(l.name).toUpperCase()),
    nums = names.map((n) => parseInt(n, 10)).filter(isFinite);
  const near = (r: string) =>
    nums.some((n) => {
      const d = Math.abs(n - parseInt(r, 10)) % 36;
      return Math.min(d, 36 - d) <= 4;
    });
  const out: ActiveRunways = {};
  for (const icao in rules.rw) {
    const R = rules.rw[icao],
      exact = names.length && names.every((n) => R.arr.has(n));
    out[icao] = {
      arr: exact ? names.slice() : [...R.arr].filter(near),
      dep: [...R.dep].filter(near),
    };
  }
  return out;
}
export interface Feat {
  p: any;
  g: any;
  zi: number;
  o: number;
  zin?: number;
  zout?: number;
  bb: number[];
}
/** The drawable features of the layers that are on, lowest z-index first. */
export function buildFeats(layers: MapLayer[], on: Set<string>): Feat[] {
  const feats: Feat[] = [];
  let o = 0;
  for (const l of layers) {
    if (!on.has(l.path)) continue;
    const m = FILES.get(l.path);
    if (!m) continue;
    for (const f of m.features)
      feats.push({
        p: f.p,
        g: f.g,
        zi: f.p["z-index"] ?? 4,
        o: o++,
        zin: m.zoomin,
        zout: m.zoomout,
        bb: f.bb || (f.bb = bbox(f.g)),
      });
  }
  feats.sort((a, b) => a.zi - b.zi || a.o - b.o);
  return feats;
}
export function runwayHit(spec: any, active: ActiveRunways) {
  for (const icao in spec) {
    const a = active[icao];
    if (!a) continue;
    for (const role of ["arr", "dep"] as const)
      for (const r of spec[icao][role] || []) if ((a[role] || []).includes(r)) return true;
  }
  return false;
}
export const sectorHit = (list: string[] | undefined, owned: Set<string>) =>
  (list || []).some((e) => e.split("+").every((s) => owned.has(s)));
export function isActive(
  act: any,
  st: { runways: ActiveRunways; owned: Set<string>; others: Set<string> },
) {
  if (!act) return true;
  const has = (k: string) => Object.prototype.hasOwnProperty.call(act, k),
    un = act.unactiveRunway || act.unactiveRunways,
    pos: boolean[] = [];
  if (has("activeRunways")) pos.push(runwayHit(act.activeRunways, st.runways));
  if (has("sectorOwnedByMe") && has("sectorOwnedByOthers"))
    pos.push(
      sectorHit(act.sectorOwnedByMe, st.owned) && sectorHit(act.sectorOwnedByOthers, st.others),
    );
  else if (has("sectorOwnedByMe")) pos.push(sectorHit(act.sectorOwnedByMe, st.owned));
  else if (has("sectorOwnedByOthers")) pos.push(sectorHit(act.sectorOwnedByOthers, st.others));
  if (un && runwayHit(un, st.runways)) return false;
  if (pos.length === 0) return !!un;
  return pos.some(Boolean);
}
export function symbol(
  ctx: CanvasRenderingContext2D,
  type: string,
  x: number,
  y: number,
  col: string,
) {
  ctx.strokeStyle = col;
  ctx.fillStyle = col;
  ctx.lineWidth = 1;
  ctx.setLineDash([]);
  const s = 4;
  const poly = (pts: number[][], fill?: boolean) => {
    ctx.beginPath();
    pts.forEach((p, i) => (i ? ctx.lineTo(x + p[0], y + p[1]) : ctx.moveTo(x + p[0], y + p[1])));
    ctx.closePath();
    fill ? ctx.fill() : ctx.stroke();
  };
  const circ = (r: number, fill?: boolean) => {
    ctx.beginPath();
    ctx.arc(x, y, r, 0, 6.2832);
    fill ? ctx.fill() : ctx.stroke();
  };
  const line = (a: number, b: number, c: number, d: number) => {
    ctx.beginPath();
    ctx.moveTo(x + a, y + b);
    ctx.lineTo(x + c, y + d);
    ctx.stroke();
  };
  const hex = (r: number) =>
    poly(
      [0, 1, 2, 3, 4, 5].map((i) => [
        r * Math.cos((i * Math.PI) / 3),
        r * Math.sin((i * Math.PI) / 3),
      ]),
    );
  switch (type) {
    case "point":
      circ(1.5, true);
      break;
    case "circle":
      circ(s);
      break;
    case "square":
      poly([
        [-s, -s],
        [s, -s],
        [s, s],
        [-s, s],
      ]);
      break;
    case "diamond":
      poly([
        [0, -s],
        [s, 0],
        [0, s],
        [-s, 0],
      ]);
      break;
    case "diamond_cross":
      poly([
        [0, -s],
        [s, 0],
        [0, s],
        [-s, 0],
      ]);
      line(-s, 0, s, 0);
      line(0, -s, 0, s);
      break;
    case "circle_cross":
      circ(s);
      line(-s, 0, s, 0);
      line(0, -s, 0, s);
      break;
    case "cross":
      line(-s, 0, s, 0);
      line(0, -s, 0, s);
      break;
    case "cross_large":
      line(-s * 1.6, 0, s * 1.6, 0);
      line(0, -s * 1.6, 0, s * 1.6);
      break;
    case "x":
      line(-s, -s, s, s);
      line(-s, s, s, -s);
      break;
    case "asterix":
      line(-s, 0, s, 0);
      line(-s * 0.6, -s, s * 0.6, s);
      line(-s * 0.6, s, s * 0.6, -s);
      break;
    case "triangle_hollow":
    case "triangle_hollow_thick_bottom_border":
      poly([
        [0, -s - 1],
        [s + 1, s],
        [-s - 1, s],
      ]);
      break;
    case "triangle_filled":
      poly(
        [
          [0, -s - 1],
          [s + 1, s],
          [-s - 1, s],
        ],
        true,
      );
      break;
    case "triangle_with_circle_rings":
      poly([
        [0, -s],
        [s, s - 1],
        [-s, s - 1],
      ]);
      circ(s + 3);
      break;
    case "circle_with_outer_rings":
      circ(2, true);
      circ(s + 1);
      circ(s + 4);
      break;
    case "vor":
    case "vor_classic":
      hex(s + 1);
      circ(1, true);
      break;
    case "vor_dme":
    case "vortac":
      hex(s + 1);
      circ(1, true);
      poly([
        [-s - 2, -s - 1],
        [s + 2, -s - 1],
        [s + 2, s + 1],
        [-s - 2, s + 1],
      ]);
      break;
    case "dme":
      poly([
        [-s - 1, -s],
        [s + 1, -s],
        [s + 1, s],
        [-s - 1, s],
      ]);
      circ(1, true);
      break;
    case "tacan":
      poly([
        [0, -s - 2],
        [s + 2, s],
        [-s - 2, s],
      ]);
      circ(1, true);
      break;
    case "ndb":
    case "ndb_classic":
    case "navaid":
      circ(1.5, true);
      ctx.setLineDash([1, 2]);
      circ(s);
      circ(s + 3);
      ctx.setLineDash([]);
      break;
    case "aerodrome":
      circ(s);
      break;
    case "aerodrome_paved":
      circ(s);
      line(-s + 1, 0, s - 1, 0);
      break;
    case "aerodrome_ticks":
      circ(s);
      line(-s - 3, 0, -s, 0);
      line(s, 0, s + 3, 0);
      line(0, -s - 3, 0, -s);
      line(0, s, 0, s + 3);
      break;
    case "aerodrome_paved_ticks":
      circ(s);
      line(-s + 1, 0, s - 1, 0);
      line(-s - 3, 0, -s, 0);
      line(s, 0, s + 3, 0);
      line(0, -s - 3, 0, -s);
      line(0, s, 0, s + 3);
      break;
  }
}

// ---------- the view ----------
export interface View {
  k: number;
  x0: number;
  y0: number;
  widthNM: number;
  pxPerNM: number;
  W: number;
  H: number;
  px: (lon: number) => number;
  py: (lat: number) => number;
}
/** Zoom 9 ≈ 40 NM across 1600 px; each level doubles. Mercator about `center`. */
export function view(W: number, H: number, center: number[], refLat: number, zoom: number): View {
  const widthNM = 40 * Math.pow(2, 9 - zoom) * (W / 1600);
  const k = W / ((widthNM / (60 * Math.cos(refLat * D2R))) * D2R),
    x0 = center[1] * D2R,
    y0 = mercY(center[0]);
  return {
    k,
    x0,
    y0,
    widthNM,
    pxPerNM: W / widthNM,
    W,
    H,
    px: (lon) => (lon * D2R - x0) * k + W / 2,
    py: (lat) => -(mercY(lat) - y0) * k + H / 2,
  };
}
export function drawMap(
  ctx: CanvasRenderingContext2D,
  v: View,
  feats: Feat[],
  st: { runways: ActiveRunways; owned: Set<string>; others: Set<string> },
  zoom: number,
) {
  const { W, H } = v;
  ctx.fillStyle = SCOPE_BG;
  ctx.fillRect(0, 0, W, H);
  const ring = (r: number[][]) => {
    for (let i = 0; i < r.length; i++) {
      const x = v.px(r[i][0]),
        y = v.py(r[i][1]);
      i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
    }
  };
  for (const f of feats) {
    const p = f.p,
      zin = p.zoomin ?? f.zin,
      zout = p.zoomout ?? f.zout;
    if (zin != null && zoom < zin) continue;
    if (zout != null && zoom > zout) continue;
    if (!isActive(p.activation, st)) continue;
    const bb = f.bb;
    if (v.px(bb[2]) < -50 || v.px(bb[0]) > W + 50 || v.py(bb[1]) < -50 || v.py(bb[3]) > H + 50)
      continue;
    const g = f.g,
      t = g.type;
    if (t === "Polygon" || t === "MultiPolygon") {
      const polys = t === "Polygon" ? [g.coordinates] : g.coordinates;
      ctx.beginPath();
      for (const poly of polys)
        for (const r of poly) {
          ring(r);
          ctx.closePath();
        }
      const fs = p.fillStyle || {};
      ctx.fillStyle = rgb(fs.color, fs.opacity ?? 1, [65, 65, 65]);
      ctx.fill("evenodd");
      if (p.lineStyle) {
        const ls = p.lineStyle;
        ctx.strokeStyle = rgb(ls.color, ls.opacity ?? 1, [54, 54, 54]);
        ctx.lineWidth = Math.max(1, Math.trunc(ls.width ?? 1));
        ctx.setLineDash(ls.dashArray || []);
        ctx.stroke();
      }
    } else if (t === "LineString" || t === "MultiLineString") {
      const lines = t === "LineString" ? [g.coordinates] : g.coordinates,
        ls = p.lineStyle || {};
      ctx.beginPath();
      for (const l of lines) ring(l);
      ctx.strokeStyle = rgb(ls.color, ls.opacity ?? 1, [54, 54, 54]);
      ctx.lineWidth = Math.max(1, Math.trunc(ls.width ?? 1));
      ctx.setLineDash(ls.dashArray || []);
      ctx.stroke();
    } else if (t === "MultiPoint") {
      for (const pt of g.coordinates) {
        const x = v.px(pt[0]),
          y = v.py(pt[1]);
        if (p.pointStyle && p.pointStyle.type)
          symbol(
            ctx,
            p.pointStyle.type,
            x,
            y,
            rgb(p.pointStyle.color, p.pointStyle.opacity ?? 1, [255, 255, 255]),
          );
        if (p.textStyle && p.textStyle.text) {
          const ts = p.textStyle,
            size = ts.fontSize || 10;
          ctx.font = `${ts.fontWeight || 400} ${size}px ${ts.fontFamily ? `"${ts.fontFamily}", ` : ""}Arial, sans-serif`;
          ctx.fillStyle = rgb(ts.color, 1, [255, 255, 255]);
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          String(ts.text)
            .replace(/\{[^}]*\}/g, "")
            .split("\n")
            .forEach((ln, i) => ctx.fillText(ln, x, y + i * size));
        }
      }
    }
  }
  ctx.setLineDash([]);
}

/** The unit for a scenario (autoUnit in app.js): its most common airport
 *  when it has ILS lines; else the session's own ICAO when the deck knows it
 *  (LFPG → that airport's unit, LFFF → that centre's maps); else the first
 *  four letters of a controller or pseudo-pilot callsign.
 *
 *  The ICAO step is the deck's addition: an en-route session lists only its
 *  NEIGHBOURS as controllers, so the callsigns alone gave a Paris session the
 *  Reims maps. It comes after the ILS lines on purpose — what the scenario
 *  itself says about its airport is better evidence than a name.
 *
 *  The deck passes the ICAO its SLOT NAME spells ("LFFF_2.3_CONFIG26", "LFPG
 *  evening") and nothing else. Not the export plate's ICAO: on an unnamed
 *  slot that is the plate's own guess from the controller callsigns, and any
 *  plate edit (a pseudo-pilot toggle, a custom file name) pins that guess, so
 *  a pinned plate does not prove the ICAO was typed. */
export function autoUnit(units: MapUnit[], scn: any, icao?: string): MapUnit | null {
  if (!units.length) return null;
  let pick: MapUnit | undefined;
  if (scn && scn.ils.length) {
    const cnt: Record<string, number> = {};
    scn.aircraft.forEach((a: any) => {
      for (const k of [a.dest, a.origin]) if (k) cnt[k] = (cnt[k] || 0) + 1;
    });
    const order = Object.keys(cnt).sort((x, y) => cnt[y] - cnt[x]);
    for (const icao of order) {
      pick = units.find((u) => u.key === icao);
      if (pick) break;
    }
  }
  const own = String(icao || "")
    .trim()
    .toUpperCase();
  if (!pick && own)
    pick =
      units.find((u) => u.key === own) ||
      units.find((u) => u.acc === own && /UIR/.test(u.key)) ||
      units.find((u) => u.acc === own && u.key === "_maps");
  if (!pick && scn) {
    const names = scn.controllers
      .map((c: any) => c.callsign)
      .concat(scn.aircraft.map((a: any) => a.pseudo || ""));
    for (const n of names) {
      const acc = n.slice(0, 4).toUpperCase();
      pick =
        units.find((u) => u.acc === acc && /UIR/.test(u.key)) ||
        units.find((u) => u.acc === acc && u.key === "_maps");
      if (pick) break;
    }
  }
  return pick || null;
}
