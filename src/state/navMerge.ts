// navMerge.ts — combining the navdata of several sector (.sct) and ESE files
// (7.15.0). Pure: parsed results in, one combined result and an account of
// what happened out. The parsers and everything that reads navdata are
// untouched — a combined list has the same shape as one file's.
//
// One rule everywhere: WHAT IS LOADED STAYS. Merging never moves, renames or
// removes an entry that is already there, and a new entry goes after the ones
// that are, so every name that resolved before a merge resolves to the same
// point after it (most readers take the first fix of a name, one takes the
// last: neither changes its answer, because a loaded name gets no new entry,
// whatever its type). Inside one section of one file the sector parser does
// the same — a second fix of a name is left out — and the real packages need
// it: procedure points such as 20LOC or CF27 exist once per airport, hundreds
// of miles apart, in a single file already. The merge applies it across
// sections and files, which is stricter: a loaded VOR keeps a new file's NDB
// of that name out.
//
// The price is that order matters: where two packages give one name two
// places, the package loaded first wins, and the other one's procedures that
// run through that name follow the loaded place (starsThrough counts them so
// the deck can say so before anything is stored).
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
  /** Fix names the new files place somewhere else than the LOADED fix of that name. */
  elsewhere: string[];
  /** Fix names that are not loaded and that two of the new files place differently. */
  between: string[];
  /** The same two lists for airports. */
  airportsElsewhere: string[];
  airportsBetween: string[];
  /** Loaded fix and airport names the new files give at the loaded place but
   *  not letter for letter: another type, or a place within SAME_PLACE_NM. */
  altered: string[];
  /** Loaded runways ("LFAA 09/27") the new files give other ends or headings. */
  runwaysChanged: string[];
}
export interface EseStats {
  positions: Count;
  /** Loaded positions (callsigns) the new files give another name or type. */
  positionsChanged: string[];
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

/** Two fixes of one name closer than this are the same fix: files round to the
 *  second at worst (about 30 m), and a fix that really moved moved further. */
export const SAME_PLACE_NM = 0.05;

const up = (s: any) => String(s ?? "").toUpperCase();
const count = (before: number, total: number, already: number): Count => ({
  before,
  added: total - before,
  already,
  total,
});

/** `base` plus the entries of `add` whose key no entry of `base` has. With
 *  `tell`, also the keys that are there with other details than the new entry's. */
function addNew(base: any[], add: any[], key: (x: any) => string, tell = false) {
  const have = new Map<string, any[]>();
  for (const x of base) {
    const k = key(x);
    const l = have.get(k);
    if (l) l.push(x);
    else have.set(k, [x]);
  }
  const list = base.slice();
  const changed: string[] = [];
  const told = new Set<string>();
  let already = 0;
  for (const x of add) {
    const k = key(x);
    const there = have.get(k);
    if (!there) {
      list.push(x);
      continue;
    }
    already++;
    if (!tell || told.has(k)) continue;
    const j = JSON.stringify(x);
    if (there.every((o) => JSON.stringify(o) !== j)) {
      told.add(k);
      changed.push(k);
    }
  }
  return { list, count: count(base.length, list.length, already), changed };
}

/** Letter for letter the same fix or airport (whatever else an entry may carry). */
const sameEntry = (o: any, x: any) =>
  up(o?.name) === up(x?.name) && o?.type === x?.type && o?.lat === x?.lat && o?.lon === x?.lon;

/** The same by NAME, saying which names the new file places somewhere else. A
 *  file can hold a name more than once (the sector parser keeps one per
 *  section), so a name is judged on every copy: `elsewhere` when any of them
 *  is far from every loaded fix of the name, `altered` when none is and one of
 *  them is not a loaded entry letter for letter. */
function addNamed(base: any[], add: any[]) {
  const have = new Map<string, any[]>();
  for (const x of base) {
    const k = up(x?.name);
    const l = have.get(k);
    if (l) l.push(x);
    else have.set(k, [x]);
  }
  const list = base.slice();
  const far = new Set<string>();
  const near = new Set<string>();
  let already = 0;
  for (const x of add) {
    const k = up(x?.name);
    const there = have.get(k);
    if (!there) {
      list.push(x);
      continue;
    }
    already++;
    if (far.has(k)) continue;
    if (
      there.every(
        (o) => !(distanceNm(+o.lat, +o.lon, +x.lat, +x.lon) <= SAME_PLACE_NM), // NaN counts as far
      )
    )
      far.add(k);
    else if (!near.has(k) && there.every((o) => !sameEntry(o, x))) near.add(k);
  }
  return {
    list,
    count: count(base.length, list.length, already),
    elsewhere: [...far],
    altered: [...near].filter((k) => !far.has(k)),
  };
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

const runwayLabel = (key: string) => {
  const [apt, a, b] = key.split("|");
  return `${apt} ${a}/${b}`;
};
const positionLabel = (key: string) => key.slice(0, key.lastIndexOf(":"));

function sctStep(base: SctData, add: SctData) {
  const w = addNamed(base.waypoints || [], add.waypoints || []);
  const a = addNamed(base.airports || [], add.airports || []);
  const r = addNew(base.runways || [], add.runways || [], runwayKey, true);
  return { data: { waypoints: w.list, airports: a.list, runways: r.list } as SctData, w, a, r };
}

/** One file onto loaded data: every difference it reports is against `base`. */
export function mergeSct(base: SctData, add: SctData): { data: SctData; stats: SctStats } {
  const s = sctStep(base, add);
  return {
    data: s.data,
    stats: {
      waypoints: s.w.count,
      airports: s.a.count,
      runways: s.r.count,
      elsewhere: s.w.elsewhere,
      between: [],
      airportsElsewhere: s.a.elsewhere,
      airportsBetween: [],
      altered: [...s.w.altered, ...s.a.altered],
      runwaysChanged: s.r.changed.map(runwayLabel),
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
// What a file brings that the loaded outline already has is NOT stored again:
// the generator takes its direction reference from the mean of every line's
// ends, so a repeated line would move it — and change which aircraft an ENTRY
// DIRECTION rule picks — although the FIR itself did not change.
//
//  · A line is the loaded line when it has the same two ends, traced either
//    way, and the two level bands overlap or touch. The band is the hull over
//    the sectors a file carries, so a package that covers a FIR only in part
//    gives the same line a narrower band: the loaded line then keeps its band,
//    or is widened to the two bands together (which adds no level neither file
//    has), and takes the new sectors' numbers. Only bands that are apart make
//    a second line.
//  · A sector whose lines have exactly the ends of a loaded sector's, each of
//    them a loaded line in that sense, is that sector again and brings no
//    number (the parser makes the same call for a stack of sectors sharing
//    one outline).
//
// A loaded line therefore keeps its ends, its place in the list and its sector
// numbers; its band can only widen. That is exact for the readers: the
// crossing scan (firstBoundaryHit) looks at ends and band only, never at
// direction; insideFir counts a line once per sector number it carries,
// whichever way it runs. Whichever of two packages was loaded first, "inside"
// and the lines to cross at a level come out the same. The NUMBER of stored
// lines can differ by a few — a file that writes one side on two lines keeps
// both when it is loaded first and has them folded into the loaded line when
// it comes second; bands that are apart, or a third package, do the same — and
// the direction reference with it (55 m on the real packages).
const endsKey = (sg: number[]) => {
  const a = `${sg[0]},${sg[1]}`,
    b = `${sg[2]},${sg[3]}`;
  return sg[0] < sg[2] || (sg[0] === sg[2] && sg[1] <= sg[3]) ? `${a};${b}` : `${b};${a}`;
};
/** `sg`'s level band lies within `of`'s. */
const bandWithin = (sg: number[], of: number[]) => of[4] <= sg[4] && sg[5] <= of[5];
/** The two bands overlap or touch: together they are one band, with no level added. */
const bandsMeet = (a: number[], b: number[]) => a[4] <= b[5] && b[4] <= a[5];

/** For each sector number: the indices of the lines that carry it, and its outline. */
function sectorOutlines(segs: number[][]) {
  const lines = new Map<number, number[]>();
  segs.forEach((sg, i) => {
    for (let k = 6; k < sg.length; k++) {
      const l = lines.get(sg[k]);
      if (l) l.push(i);
      else lines.set(sg[k], [i]);
    }
  });
  const out = new Map<number, { lines: number[]; outline: string }>();
  for (const [ord, l] of lines)
    out.set(ord, {
      lines: l,
      outline: l
        .map((i) => endsKey(segs[i]))
        .sort()
        .join("|"),
    });
  return out;
}

/** One FIR's outline from two files. `grew` is false when the new file added nothing. */
export function mergeFir(base: number[][], add: number[][]): { segs: number[][]; grew: boolean } {
  const segs = base.map((sg) => sg.slice());
  // Only LOADED lines are looked up: two identical lines inside the new file
  // stay two, as the parser gave them.
  const at = new Map<string, number[]>();
  const whole = new Set<string>(); // lines with no level band (navdata saved long ago)
  base.forEach((sg, i) => {
    if (sg.length < 6) return void whole.add(sg.join(","));
    const k = endsKey(sg);
    const l = at.get(k);
    if (l) l.push(i);
    else at.set(k, [i]);
  });
  /** The loaded line this one is: one that has its band already, else one whose band meets it. */
  const loadedLine = (sg: number[]) => {
    const same = at.get(endsKey(sg)) || [];
    const i = same.find((j) => bandWithin(sg, segs[j]));
    return i !== undefined ? i : same.find((j) => bandsMeet(sg, segs[j]));
  };

  const known = new Set([...sectorOutlines(base).values()].map((s) => s.outline));
  let next = 0;
  for (const sg of base) for (let i = 6; i < sg.length; i++) next = Math.max(next, sg[i] + 1);
  // new file's sector number -> its number here; absent = that sector is loaded
  const renumber = new Map<number, number>();
  const incoming = [...sectorOutlines(add).entries()].sort((a, b) => a[0] - b[0]);
  for (const [ord, s] of incoming) {
    const loaded = known.has(s.outline) && s.lines.every((i) => loadedLine(add[i]) !== undefined);
    if (!loaded) renumber.set(ord, next++);
  }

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
    const i = loadedLine(sg);
    if (i === undefined) {
      segs.push([...sg.slice(0, 6), ...ords]);
      grew = true;
      continue;
    }
    const line = segs[i];
    if (!bandWithin(sg, line)) {
      line[4] = Math.min(line[4], sg[4]);
      line[5] = Math.max(line[5], sg[5]);
      grew = true;
    }
    if (ords.length) {
      line.push(...ords);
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

function eseStep(base: EseData, add: EseData) {
  const p = addNew(base.positions || [], add.positions || [], positionKey, true);
  const s = addNew(base.stars || [], add.stars || [], starKey);
  const c = addNew(base.copx || [], add.copx || [], copxKey);
  const g = addNew(base.gates || [], add.gates || [], gateKey);
  const f = mergeFirBounds(base.firBounds || {}, add.firBounds || {});
  const data: EseData = {
    positions: p.list,
    stars: s.list,
    copx: c.list,
    gates: g.list,
    firBounds: f.bounds,
  };
  return { data, p, s, c, g, f };
}

/** One file onto loaded data: every difference it reports is against `base`. */
export function mergeEse(base: EseData, add: EseData): { data: EseData; stats: EseStats } {
  const { data, p, s, c, g, f } = eseStep(base, add);
  return {
    data,
    stats: {
      positions: p.count,
      positionsChanged: p.changed.map(positionLabel),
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
  // A difference with what is LOADED and one between two of the new files are
  // not the same thing to tell: in the first the loaded entry stays, in the
  // second the first new file's does.
  const loadedFix = new Set(data.waypoints.map((w) => up(w?.name)));
  const loadedApt = new Set(data.airports.map((a) => up(a?.name)));
  const loadedRwy = new Set(data.runways.map(runwayKey));
  const steps: ReturnType<typeof sctStep>[] = [];
  for (const f of files) {
    const m = sctStep(data, f);
    data = m.data;
    steps.push(m);
  }
  const fixes = uniq(steps.flatMap((s) => s.w.elsewhere));
  const apts = uniq(steps.flatMap((s) => s.a.elsewhere));
  return {
    data,
    stats: {
      waypoints: sumCount(
        (base.waypoints || []).length,
        data.waypoints.length,
        steps.map((s) => s.w.count),
      ),
      airports: sumCount(
        (base.airports || []).length,
        data.airports.length,
        steps.map((s) => s.a.count),
      ),
      runways: sumCount(
        (base.runways || []).length,
        data.runways.length,
        steps.map((s) => s.r.count),
      ),
      elsewhere: fixes.filter((n) => loadedFix.has(n)),
      between: fixes.filter((n) => !loadedFix.has(n)),
      airportsElsewhere: apts.filter((n) => loadedApt.has(n)),
      airportsBetween: apts.filter((n) => !loadedApt.has(n)),
      altered: [
        ...uniq(steps.flatMap((s) => s.w.altered)).filter((n) => loadedFix.has(n)),
        ...uniq(steps.flatMap((s) => s.a.altered)).filter((n) => loadedApt.has(n)),
      ],
      runwaysChanged: uniq(steps.flatMap((s) => s.r.changed))
        .filter((k) => loadedRwy.has(k))
        .map(runwayLabel),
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
  const loadedPos = new Set(data.positions.map(positionKey));
  const steps: ReturnType<typeof eseStep>[] = [];
  for (const f of files) {
    const m = eseStep(data, f);
    data = m.data;
    steps.push(m);
  }
  const was = new Set(before);
  return {
    data,
    stats: {
      positions: sumCount(
        (base.positions || []).length,
        data.positions.length,
        steps.map((s) => s.p.count),
      ),
      positionsChanged: uniq(steps.flatMap((s) => s.p.changed))
        .filter((k) => loadedPos.has(k))
        .map(positionLabel),
      stars: sumCount(
        (base.stars || []).length,
        data.stars.length,
        steps.map((s) => s.s.count),
      ),
      copx: sumCount(
        (base.copx || []).length,
        data.copx.length,
        steps.map((s) => s.c.count),
      ),
      gates: sumCount(
        (base.gates || []).length,
        data.gates.length,
        steps.map((s) => s.g.count),
      ),
      firs: {
        before: before.length,
        total: Object.keys(data.firBounds).length,
        added: uniq(steps.flatMap((s) => s.f.added)),
        // a FIR one file of the batch brought and a later one extended is new, not joined
        joined: uniq(steps.flatMap((s) => s.f.joined)).filter((f) => was.has(f)),
      },
    },
  };
}

// ---------- what the deck says before it merges ----------
/** The generation of ESE data this build stores: sector numbers on the FIR
 *  lines of closed sectors, a climbLevel key on every COPX (since 7.12.0).
 *  The deck keeps it in sb:meta (eseGen) with every ESE load. */
export const ESE_GEN = 712;

/** ESE data stored by a version before 7.12.0, and what shows it: its COPX
 *  carry no climb levels ("copx"), or no FIR line carries a sector number
 *  ("lines"). Nothing can add those afterwards, and the readers take ANY
 *  new-shape entry as proof that all of it is new (the "parsed by an older
 *  version" hints go, "inside the FIR" is then judged on whatever part a merge
 *  brought) — so such data is replaced, never merged into.
 *
 *  COPX without the key are proof, whatever else is there. Lines without
 *  numbers are not: a file whose every sector is open (a circle in the
 *  border) has only such lines. `gen` settles that case — the mark stored
 *  with the data (sb:meta eseGen) says its lines came from a parse of today's
 *  kind. Without the mark "lines" says what is seen, not when it was stored. */
export function oldEse(
  d: Partial<EseData> | null | undefined,
  gen?: unknown,
): false | "copx" | "lines" {
  const copx = d?.copx || [];
  if (copx.length && !copx.some((c) => c && "climbLevel" in c)) return "copx";
  if (typeof gen === "number" && gen >= ESE_GEN) return false;
  const lines = Object.values(d?.firBounds || {}).flat();
  return lines.length && !lines.some((sg) => Array.isArray(sg) && sg.length > 6) ? "lines" : false;
}

// ---------- the order to take a batch in ----------
// Among the files of one batch the first one wins a key, as loaded data does
// over anything new. So a REPLACE by the packages that are loaded — a refresh
// — must take them in the order they were loaded in, or what the first
// package won goes to another.
//
// 1. The loaded file list comes first. Picked files it names are taken in its
//    order, whatever they hold: a newer cycle keeps its package's place.
// 2. The list may hold entries no picked file answers to — "earlier data"
//    (navdata from before 7.15.0), pasted text, a file left out or come back
//    under a new name. Only that many of the other picked files can be loaded
//    packages, and only if they look it: nearly all their names are loaded
//    (LOADED_SHARE). Where such a file belongs among the listed ones is read
//    from the loaded lists themselves — a list is the first file's entries,
//    then what the second added, and so on, so the file that holds the most
//    of the head of what is still to be accounted for was loaded next. That
//    is counted on names first, by amount: a newer cycle still holds its
//    package's names, whatever it moved or revised. Only where names leave
//    two files level do whole entries decide (a name two packages place
//    differently is loaded as the first one's).
// 3. Every other file is new: after those, in the order picked. A file that
//    was never loaded is never put ahead of one that was.
//
// With the files that were loaded, unchanged, the result is the loaded data
// again: the order is theirs, except between files of which one holds
// everything the other does, where it makes no difference.

/** One loaded list and each file's list of the same kind, under one key. */
interface Reading {
  loaded: any[] | undefined;
  files: (any[] | undefined)[];
  key: (x: any) => string;
}

/** A file counts as one of the loaded packages, or a newer cycle of one, when
 *  at least this share of its names is loaded: every name of a package that
 *  was loaded is, whoever won it, and a new cycle adds few. Not proof — the
 *  ESE files of two neighbouring regions can share this much — which is why
 *  it only ever fills an entry of the list that no picked file answers to. */
export const LOADED_SHARE = 0.9;

/** The order to take the picked files in (indices into `names`). `listed` is
 *  the loaded file list; `pairs` are the lists read both ways: the reading by
 *  name and the reading by entry. */
function takeOrder(
  readings: Reading[],
  pairs: [number, number][],
  listed: string[],
  names: string[],
): number[] {
  const byName = pairs.map(([n]) => n);
  const all = names.map((_, i) => i);
  const slot = (i: number) => listed.indexOf(names[i]);
  const placed = all.filter((i) => slot(i) >= 0).sort((a, b) => slot(a) - slot(b) || a - b);
  const others = all.filter((i) => slot(i) < 0);
  // entries of the list no picked file answers to (a list with none at all is
  // one such entry: the loaded data came from somewhere)
  const open = Math.max(listed.length, 1) - new Set(placed.map(slot)).size;
  if (names.length < 2 || open <= 0) return [...placed, ...others];

  const has = readings.map((r) => r.files.map((f) => new Set((f || []).map(r.key))));
  const seq = readings.map((r) => [...new Set((r.loaded || []).map(r.key))]);
  const was = seq.map((q) => new Set(q));
  const loadedPackage = (i: number) => {
    let mine = 0;
    let there = 0;
    for (const r of byName)
      for (const k of has[r][i]) {
        mine++;
        if (was[r].has(k)) there++;
      }
    // (a file with no names at all — an ESE of sectors and COPX only — cannot be
    // judged this way: its entries decide)
    return there >= LOADED_SHARE * mine;
  };
  const cands = others.filter(loadedPackage);
  if (!cands.length) return [...placed, ...others];

  /** These files in the order the loaded lists were built in; `set` is in the
   *  order to fall back on. Listed files keep the list's order among them. */
  const built = (set: number[]) => {
    const left = new Set(set);
    const taken = readings.map(() => new Set<string>());
    const order: number[] = [];
    while (left.size) {
      const nextListed = placed.find((i) => left.has(i));
      const eligible = set.filter((i) => left.has(i) && (slot(i) < 0 || i === nextListed));
      let first = eligible[0];
      if (eligible.length > 1) {
        // How much each holds of the head of what is left: per reading, as
        // many keys from the front as the one that holds the fewest holds in
        // all — the same stretch for everyone. (A reading in which one of
        // them has no entry of any kind says nothing between them.)
        const head = (r: number): number[] => {
          if (eligible.some((i) => !has[r][i].size)) return eligible.map(() => 0);
          const rest = seq[r].filter((k) => {
            if (taken[r].has(k)) return false;
            for (const i of left) if (has[r][i].has(k)) return true;
            return false;
          });
          const holds = (i: number, upTo: number) => {
            let h = 0;
            for (let j = 0; j < upTo; j++) if (has[r][i].has(rest[j])) h++;
            return h;
          };
          const inAll = eligible.map((i) => holds(i, rest.length)).filter((m) => m > 0);
          const width = inAll.length ? Math.min(...inAll) : 0;
          return eligible.map((i) => holds(i, width));
        };
        const sum = (rs: number[]) =>
          rs.map(head).reduce(
            (t, h) => t.map((n, j) => n + h[j]),
            eligible.map(() => 0),
          );
        // Names first: a newer cycle still holds its package's names, whatever
        // it moved or revised. Whole entries only where names cannot tell.
        const names = sum(byName);
        const entries = sum(readings.map((_, r) => r).filter((r) => !byName.includes(r)));
        // Equal in both: the file loaded next lost nothing — every entry of it
        // whose name is still to be accounted for is loaded as it has it.
        const lost = (i: number) => {
          let n = 0;
          for (const [byKey, byEntry] of pairs) {
            const key = readings[byKey].key;
            const entry = readings[byEntry].key;
            for (const x of readings[byKey].files[i] || []) {
              const k = key(x);
              if (was[byKey].has(k) && !taken[byKey].has(k) && !was[byEntry].has(entry(x))) n++;
            }
          }
          return n;
        };
        let best = [-1, -1, 0];
        eligible.forEach((i, j) => {
          const mine = [names[j], entries[j], 0];
          const d = mine[0] - best[0] || mine[1] - best[1];
          if (d < 0) return;
          mine[2] = -lost(i);
          if (d > 0 || mine[2] > best[2]) [first, best] = [i, mine];
        });
      }
      order.push(first);
      left.delete(first);
      readings.forEach((_, r) => {
        for (const k of has[r][first]) taken[r].add(k);
      });
    }
    return order;
  };
  let core = built([...placed, ...cands]);
  if (cands.length > open) {
    // more look-alikes than entries to fill: the ones the lists put first
    const standIns = core.filter((i) => slot(i) < 0).slice(0, open);
    core = built([...placed, ...cands.filter((i) => standIns.includes(i))]);
  }
  return [...core, ...others.filter((i) => !core.includes(i))];
}

const nameKey = (x: any) => up(x?.name);
const fixEntry = (x: any) => `${up(x?.name)}|${x?.type}|${x?.lat}|${x?.lon}`;
const whole = (x: any) => JSON.stringify(x);
const starName = (x: any) => `${up(x?.airport)}|${up(x?.runway)}|${x?.name}`;

/** The order to take picked sector files in, given the loaded sector data and
 *  the loaded file list (indices into `files`). */
export function sctTakeOrder(
  loaded: SctData,
  listed: string[],
  files: { name: string; data: SctData }[],
): number[] {
  const read = (pick: (d: SctData) => any[], ...keys: ((x: any) => string)[]) =>
    keys.map((key) => ({ loaded: pick(loaded), files: files.map((f) => pick(f.data)), key }));
  return takeOrder(
    [
      ...read((d) => d.waypoints, nameKey, fixEntry),
      ...read((d) => d.airports, nameKey, fixEntry),
      ...read((d) => d.runways, runwayKey, whole),
    ],
    [
      [0, 1],
      [2, 3],
      [4, 5],
    ],
    listed,
    files.map((f) => f.name),
  );
}

/** The same for ESE files: positions and STARs by name and by entry, COPX and
 *  gates by entry. */
export function eseTakeOrder(
  loaded: EseData,
  listed: string[],
  files: { name: string; data: EseData }[],
): number[] {
  const read = (pick: (d: EseData) => any[], ...keys: ((x: any) => string)[]) =>
    keys.map((key) => ({ loaded: pick(loaded), files: files.map((f) => pick(f.data)), key }));
  return takeOrder(
    [
      ...read((d) => d.positions, positionKey, whole),
      ...read((d) => d.stars, starName, starKey),
      ...read((d) => d.copx, copxKey),
      ...read((d) => d.gates, gateKey),
    ],
    [
      [0, 1],
      [2, 3],
    ],
    listed,
    files.map((f) => f.name),
  );
}

// ---------- what a REPLACE would change of what is loaded ----------
// Counted from the plan, for the deck to say before anything is stored. An
// entry counts as changed by what the readers get: most take the first entry
// of a name, one takes the last, the route check keeps every place — so a
// name is the same only when it has as many entries as before, each where its
// counterpart is.
function changed(
  loaded: any[] | undefined,
  after: any[] | undefined,
  key: (x: any) => string,
  same: (o: any, x: any) => boolean,
): Set<string> {
  const group = (l: any[] | undefined) => {
    const m = new Map<string, any[]>();
    for (const x of l || []) {
      const k = key(x);
      const g = m.get(k);
      if (g) g.push(x);
      else m.set(k, [x]);
    }
    return m;
  };
  const was = group(loaded);
  const out = new Set<string>();
  for (const [k, now] of group(after)) {
    const then = was.get(k);
    if (then && (then.length !== now.length || then.some((o, i) => !same(o, now[i])))) out.add(k);
  }
  return out;
}
const isNear = (o: any, x: any) => distanceNm(+o.lat, +o.lon, +x.lat, +x.lon) <= SAME_PLACE_NM;
const isSame = (o: any, x: any) => JSON.stringify(o) === JSON.stringify(x);

/** Loaded fix and airport names (upper case) that `after` has at other places,
 *  or at more or fewer; loaded runways ("LFAA 09/27") it has with other details. */
export function sctChanged(
  loaded: SctData,
  after: SctData,
): { fixes: Set<string>; airports: Set<string>; runways: Set<string> } {
  return {
    fixes: changed(loaded.waypoints, after.waypoints, nameKey, isNear),
    airports: changed(loaded.airports, after.airports, nameKey, isNear),
    runways: new Set(
      [...changed(loaded.runways, after.runways, runwayKey, isSame)].map(runwayLabel),
    ),
  };
}

/** Loaded positions (callsigns) that `after` has with other details. */
export function eseChanged(loaded: EseData, after: EseData): { positions: Set<string> } {
  return {
    positions: new Set(
      [...changed(loaded.positions, after.positions, positionKey, isSame)].map(positionLabel),
    ),
  };
}

/** The STARs that run through one of these fix names, and their airports. */
export function starsThrough(stars: any[], names: string[]): { count: number; airports: string[] } {
  const set = new Set(names.map(up));
  const airports: string[] = [];
  let count = 0;
  if (set.size)
    for (const s of stars || []) {
      if (!(s?.waypoints || []).some((w: any) => set.has(up(w)))) continue;
      count++;
      const a = up(s?.airport);
      if (a && !airports.includes(a)) airports.push(a);
    }
  return { count, airports };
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
