// navMerge.ts — combining the navdata of several sector (.sct) and ESE files
// (7.15.0). Pure: parsed results in, one combined result and an account of
// what happened out. The parsers and everything that reads navdata are
// untouched — a combined list has the same shape as one file's.
//
// One rule everywhere: WHAT IS LOADED STAYS. Merging never moves, renames or
// removes an entry that is already there, and a new entry goes after the ones
// that are, so every name that resolved before a merge resolves to the same
// point after it (most readers take the first fix of a name, one takes the
// last: neither changes its answer, because a loaded name gets no new entry).
// It is the rule the sector parser applies inside one file — a second fix of
// the same name is left out — and the real packages need it: procedure points
// such as 20LOC or CF27 exist once per airport, hundreds of miles apart, in a
// single file already.
//
// The other property kept on purpose: loading ONE file through here gives
// exactly what the parser gave (nothing in a file is deduplicated against
// itself), and merging a file that is already loaded changes nothing.
import { distanceNm } from "../core/geo";

export interface SctData {
  waypoints: any[];
  airports: any[];
  runways: any[];
}
export interface EseData {
  positions: any[];
  stars: any[];
  copx: any[];
  gates: any[];
  firBounds: Record<string, number[][]>;
}

/** One list before and after: `already` counts the new file's entries that were there. */
export interface Count {
  before: number;
  added: number;
  already: number;
  total: number;
}
export interface SctStats {
  waypoints: Count;
  airports: Count;
  runways: Count;
  /** Fix names the new files place somewhere else than the loaded fix of that name. */
  elsewhere: string[];
  /** The same for airports. */
  airportsElsewhere: string[];
}
export interface EseStats {
  positions: Count;
  stars: Count;
  copx: Count;
  gates: Count;
  firs: {
    before: number;
    total: number;
    /** FIRs outlined for the first time. */
    added: string[];
    /** FIRs outlined before whose outline gained lines or sectors. */
    joined: string[];
  };
}

export const emptySct = (): SctData => ({ waypoints: [], airports: [], runways: [] });
export const emptyEse = (): EseData => ({
  positions: [],
  stars: [],
  copx: [],
  gates: [],
  firBounds: {},
});

/** Two fixes of one name closer than this are the same fix (packages round differently). */
export const SAME_PLACE_NM = 0.5;

const up = (s: any) => String(s ?? "").toUpperCase();
const count = (before: number, total: number, already: number): Count => ({
  before,
  added: total - before,
  already,
  total,
});

/** `base` plus the entries of `add` whose key no entry of `base` has. */
function addNew(base: any[], add: any[], key: (x: any) => string) {
  const have = new Set<string>();
  for (const x of base) have.add(key(x));
  const list = base.slice();
  let already = 0;
  for (const x of add) {
    if (have.has(key(x))) already++;
    else list.push(x);
  }
  return { list, count: count(base.length, list.length, already) };
}

/** The same by NAME, saying which names the new file places somewhere else. */
function addNamed(base: any[], add: any[]) {
  const have = new Map<string, any[]>();
  for (const x of base) {
    const k = up(x?.name);
    const l = have.get(k);
    if (l) l.push(x);
    else have.set(k, [x]);
  }
  const list = base.slice();
  const elsewhere: string[] = [];
  const told = new Set<string>();
  let already = 0;
  for (const x of add) {
    const k = up(x?.name);
    const there = have.get(k);
    if (!there) {
      list.push(x);
      continue;
    }
    already++;
    if (told.has(k)) continue;
    const far = there.every(
      (o) => !(distanceNm(+o.lat, +o.lon, +x.lat, +x.lon) <= SAME_PLACE_NM), // NaN counts as far
    );
    if (far) {
      told.add(k);
      elsewhere.push(k);
    }
  }
  return { list, count: count(base.length, list.length, already), elsewhere };
}

const runwayKey = (r: any) => `${up(r?.airport)}|${up(r?.ident1)}|${up(r?.ident2)}`;
const positionKey = (p: any) => `${p?.callsign}:${p?.freq}`; // the parser's own key
const starKey = (s: any) =>
  [up(s?.airport), up(s?.runway), s?.name, (s?.waypoints || []).join(" "), s?.iaf].join("|");
const COPX_FIELDS = [
  "fix",
  "level",
  "destApt",
  "depApt",
  "nextFix",
  "climbLevel",
  "descendLevel",
  "kind",
  "fromFir",
  "toFir",
  "fromLower",
  "fromUpper",
  "toLower",
  "toUpper",
];
const copxKey = (c: any) => COPX_FIELDS.map((f) => String(c?.[f] ?? "")).join("|");
const gateKey = (g: any) => `${up(g?.icao)}|${g?.label}|${g?.lat}|${g?.lon}`;

export function mergeSct(base: SctData, add: SctData): { data: SctData; stats: SctStats } {
  const w = addNamed(base.waypoints || [], add.waypoints || []);
  const a = addNamed(base.airports || [], add.airports || []);
  const r = addNew(base.runways || [], add.runways || [], runwayKey);
  return {
    data: { waypoints: w.list, airports: a.list, runways: r.list },
    stats: {
      waypoints: w.count,
      airports: a.count,
      runways: r.count,
      elsewhere: w.elsewhere,
      airportsElsewhere: a.elsewhere,
    },
  };
}

// ---------- FIR outlines ----------
// A FIR's outline is a list of segments [lat1, lon1, lat2, lon2, floorFt,
// ceilFt, s1, s2, …]: the trailing numbers say which sectors of that FIR the
// line bounds, and "inside the FIR" is asked sector by sector (insideFir in
// core/geo.ts: inside when any one sector's lines are crossed an odd number of
// times). Two files number their sectors independently, so the new file's
// sectors are renumbered after the loaded ones, and the two outlines then sit
// side by side: a point is inside when either file says so.
//
// A new sector traced by exactly the lines of a loaded one is that sector
// again (the parser makes the same call for a stack of sectors sharing one
// outline) and brings nothing. A new line identical to a loaded one — same
// ends, same level band — is not stored twice: the loaded line takes its
// sectors. That is exact for both readers: the crossing scan looks at ends and
// band only, and insideFir counts a line once per sector it carries.
const segKey = (sg: number[]) => sg.slice(0, 6).join(",");

/** For each sector number, the lines that carry it. */
function sectorOutlines(segs: number[][]) {
  const lines = new Map<number, string[]>();
  for (const sg of segs) {
    if (sg.length <= 6) continue;
    const k = segKey(sg);
    for (let i = 6; i < sg.length; i++) {
      const l = lines.get(sg[i]);
      if (l) l.push(k);
      else lines.set(sg[i], [k]);
    }
  }
  const out = new Map<number, string>();
  for (const [ord, l] of lines) out.set(ord, l.sort().join("|"));
  return out;
}

/** One FIR's outline from two files. `grew` is false when the new file added nothing. */
export function mergeFir(base: number[][], add: number[][]): { segs: number[][]; grew: boolean } {
  const known = new Set(sectorOutlines(base).values());
  let next = 0;
  for (const sg of base) for (let i = 6; i < sg.length; i++) next = Math.max(next, sg[i] + 1);
  // new file's sector number -> its number here; absent = that outline is loaded
  const renumber = new Map<number, number>();
  const incoming = [...sectorOutlines(add).entries()].sort((a, b) => a[0] - b[0]);
  for (const [ord, outline] of incoming) if (!known.has(outline)) renumber.set(ord, next++);

  const segs = base.map((sg) => sg.slice());
  // Only LOADED lines are looked up: two identical lines inside the new file
  // stay two, as the parser gave them.
  const at = new Map<string, number>();
  const whole = new Set<string>(); // lines with no level band (navdata saved long ago)
  segs.forEach((sg, i) => {
    if (sg.length < 6) whole.add(sg.join(","));
    else if (!at.has(segKey(sg))) at.set(segKey(sg), i);
  });
  let grew = false;
  for (const sg of add) {
    if (sg.length < 6) {
      if (!whole.has(sg.join(","))) {
        segs.push(sg.slice());
        grew = true;
      }
      continue;
    }
    const ords: number[] = [];
    for (let i = 6; i < sg.length; i++) {
      const n = renumber.get(sg[i]);
      if (n !== undefined) ords.push(n);
    }
    const i = at.get(segKey(sg));
    if (i === undefined) {
      segs.push([...sg.slice(0, 6), ...ords]);
      grew = true;
    } else if (ords.length) {
      segs[i].push(...ords);
      grew = true;
    }
  }
  return { segs, grew };
}

export function mergeFirBounds(
  base: Record<string, number[][]>,
  add: Record<string, number[][]>,
): { bounds: Record<string, number[][]>; added: string[]; joined: string[] } {
  const bounds: Record<string, number[][]> = { ...(base || {}) };
  const added: string[] = [];
  const joined: string[] = [];
  for (const fir of Object.keys(add || {})) {
    const segs = add[fir] || [];
    if (!segs.length) continue;
    if (!(bounds[fir] || []).length) {
      bounds[fir] = segs; // a FIR only the new file outlines: as the parser gave it
      added.push(fir);
      continue;
    }
    const m = mergeFir(bounds[fir], segs);
    if (!m.grew) continue;
    bounds[fir] = m.segs;
    joined.push(fir);
  }
  return { bounds, added, joined };
}

export function mergeEse(base: EseData, add: EseData): { data: EseData; stats: EseStats } {
  const p = addNew(base.positions || [], add.positions || [], positionKey);
  const s = addNew(base.stars || [], add.stars || [], starKey);
  const c = addNew(base.copx || [], add.copx || [], copxKey);
  const g = addNew(base.gates || [], add.gates || [], gateKey);
  const f = mergeFirBounds(base.firBounds || {}, add.firBounds || {});
  return {
    data: { positions: p.list, stars: s.list, copx: c.list, gates: g.list, firBounds: f.bounds },
    stats: {
      positions: p.count,
      stars: s.count,
      copx: c.count,
      gates: g.count,
      firs: {
        before: Object.keys(base.firBounds || {}).length,
        total: Object.keys(f.bounds).length,
        added: f.added,
        joined: f.joined,
      },
    },
  };
}

// ---------- several files at once ----------
// Files are taken in the order given, each merged into what the ones before it
// made: among the files of one batch the first one's entries stay, as loaded
// data does.
const sumCount = (base: number, total: number, steps: Count[]): Count =>
  count(
    base,
    total,
    steps.reduce((n, s) => n + s.already, 0),
  );
const uniq = (l: string[]) => [...new Set(l)];

export function combineSct(base: SctData, files: SctData[]): { data: SctData; stats: SctStats } {
  let data: SctData = {
    waypoints: base.waypoints || [],
    airports: base.airports || [],
    runways: base.runways || [],
  };
  const steps: SctStats[] = [];
  for (const f of files) {
    const m = mergeSct(data, f);
    data = m.data;
    steps.push(m.stats);
  }
  return {
    data,
    stats: {
      waypoints: sumCount(
        (base.waypoints || []).length,
        data.waypoints.length,
        steps.map((s) => s.waypoints),
      ),
      airports: sumCount(
        (base.airports || []).length,
        data.airports.length,
        steps.map((s) => s.airports),
      ),
      runways: sumCount(
        (base.runways || []).length,
        data.runways.length,
        steps.map((s) => s.runways),
      ),
      elsewhere: uniq(steps.flatMap((s) => s.elsewhere)),
      airportsElsewhere: uniq(steps.flatMap((s) => s.airportsElsewhere)),
    },
  };
}

export function combineEse(base: EseData, files: EseData[]): { data: EseData; stats: EseStats } {
  let data: EseData = {
    positions: base.positions || [],
    stars: base.stars || [],
    copx: base.copx || [],
    gates: base.gates || [],
    firBounds: base.firBounds || {},
  };
  const before = Object.keys(data.firBounds);
  const steps: EseStats[] = [];
  for (const f of files) {
    const m = mergeEse(data, f);
    data = m.data;
    steps.push(m.stats);
  }
  const was = new Set(before);
  const firsAdded = uniq(steps.flatMap((s) => s.firs.added));
  return {
    data,
    stats: {
      positions: sumCount(
        (base.positions || []).length,
        data.positions.length,
        steps.map((s) => s.positions),
      ),
      stars: sumCount(
        (base.stars || []).length,
        data.stars.length,
        steps.map((s) => s.stars),
      ),
      copx: sumCount(
        (base.copx || []).length,
        data.copx.length,
        steps.map((s) => s.copx),
      ),
      gates: sumCount(
        (base.gates || []).length,
        data.gates.length,
        steps.map((s) => s.gates),
      ),
      firs: {
        before: before.length,
        total: Object.keys(data.firBounds).length,
        added: firsAdded,
        // a FIR one file of the batch brought and a later one extended is new, not joined
        joined: uniq(steps.flatMap((s) => s.firs.joined)).filter((f) => was.has(f)),
      },
    },
  };
}

/** Fix names worth showing first: published five-letter names before procedure points. */
export function namedFirst(names: string[]): string[] {
  const rank = (n: string) => (/^[A-Z]{5}$/.test(n) ? 0 : /^[A-Z]{2,3}$/.test(n) ? 1 : 2);
  return names
    .map((n, i) => ({ n, i, r: rank(n) }))
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .map((x) => x.n);
}

/** The loaded file names after a load: a merge adds to the list, anything else starts it. */
export function fileList(prev: unknown, add: string[], keep: boolean): string[] {
  if (!keep) return uniq(add);
  const was = Array.isArray(prev) ? prev.filter((x) => typeof x === "string" && x) : [];
  // Data loaded before names were kept (or from a bundle without them) is still in there.
  return uniq([...(was.length ? was : [EARLIER]), ...add]);
}
export const EARLIER = "earlier data";

/** Characters a value takes in storage. */
export const storedChars = (v: unknown) => JSON.stringify(v ?? null).length;
