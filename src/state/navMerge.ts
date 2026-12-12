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

export function combineSct(
  base: SctData,
  files: SctData[],
): { data: SctData; stats: SctStats; from: number[][] } {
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
  // where each file's entries start (partList)
  const from: number[][] = [];
  for (const f of files) {
    from.push([data.waypoints.length, data.airports.length, data.runways.length]);
    const m = sctStep(data, f);
    data = m.data;
    steps.push(m);
  }
  const fixes = uniq(steps.flatMap((s) => s.w.elsewhere));
  const apts = uniq(steps.flatMap((s) => s.a.elsewhere));
  return {
    data,
    from,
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

export function combineEse(
  base: EseData,
  files: EseData[],
): { data: EseData; stats: EseStats; from: number[][] } {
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
  const from: number[][] = [];
  for (const f of files) {
    from.push([data.positions.length, data.stars.length]);
    const m = eseStep(data, f);
    data = m.data;
    steps.push(m);
  }
  const was = new Set(before);
  return {
    data,
    from,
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
// The loaded file list (sb:meta sctFiles / eseFiles) says that order. With it
// the deck keeps where each load's entries START in the loaded lists
// (sctParts / eseParts): a merge only appends, so the entries from one start
// to the next are what that file brought — its stretch.
//
// 1. A picked file the list names takes that entry's place, whatever it holds.
// 2. An entry no picked file is named after ("earlier data", pasted text, a
//    file that comes back under another name) can be stood for by one other
//    picked file: one that holds nearly all the names the entry brought, AND
//    nearly all of whose own names the lists held by the end of its last
//    stretch (LOADED_SHARE, both ways: a neighbouring region's file holds
//    much of a package but not that much of it, or holds it and much else;
//    the file that brought the stretch had all its names there by then).
//    One file per entry and one entry per file, the best fit overall: first
//    the files whose own names are nearly all the entry's own — there by the
//    end of its first stretch, or brought by its later ones (a package that
//    was merged again has a last stretch after the packages loaded since,
//    so the second limit alone no longer keeps out a bigger file that holds
//    it) — then by names, then whole entries, then its own names there.
//    (A file that holds too little of its own package's entry has no fit
//    there; if it holds all of a smaller package that was merged again, and
//    nearly all its names were in the lists by the end of that entry's last
//    stretch, that entry is the only one it fits, and it stands for it.)
// 3. Every other file is new: after those, in the order picked.
//
// A name here is what a next cycle keeps: a fix's or an airport's name, a
// runway's airport and ends, a position's callsign, a STAR without its
// validity number (ROXOG1H is ROXOG2H a cycle later).
//
// With the files that were loaded, each once and unchanged, under any names,
// the order is the loaded one, and a REPLACE by all of them gives the lists a
// file is known by — fixes, airports, runways; positions, STARs — as they are
// loaded. Data stored before 7.15.0 is one stretch, all of it. Where the
// starts are not known for a list of several files (a bundle from elsewhere),
// rules 1 and 3 are all there is.
//
// A file that brought no entry of those lists has no stretch to be known by.
// It is new and follows the others — an .ese of sectors, COPX or gates only
// does, and its lines with it: what the lists hold is the same, their order
// is not — unless it holds what ANOTHER open entry brought: then it stands
// for that one, and of two files that hold a stretch to the letter the one
// whose own names were all there by then does, or else the one picked first.
//
// A file MERGED while it stands for an entry is named beside that entry
// (fileList), not at the end, and what it brought — then, and when it is
// merged again under that name — is kept as that entry's (partList; where
// the starts are known from the top of the lists, as 7.15.0 writes them):
// its package keeps its place in the order and stays one entry. In the refresh
// after such a merge the package comes first again, so what its newer copy
// added then wins over the packages loaded in between.

/** Where the entries of one load start in the loaded lists: the file's name,
 *  then one start per list — sector data: waypoints, airports, runways; ESE
 *  data: positions, STARs. */
export type Part = [string, ...number[]];

/** The order to take picked files in (indices into them), and for each file
 *  TAKEN the entry of the loaded list it stands for by what it holds (rule 2),
 *  or -1. */
export interface Take {
  order: number[];
  stands: number[];
}

/** A file stands for a loaded entry when it holds at least this share of the
 *  names the entry brought, and at least this share of its own names was in
 *  the lists by the end of the entry's last stretch; it is preferred where
 *  this share of its own names is the entry's own (see the order above). A
 *  next cycle drops and adds few; the files of two neighbouring regions
 *  share less than this one way or the other. */
export const LOADED_SHARE = 0.9;

export const EARLIER = "earlier data";

/** The loaded file names as kept (a bundle from elsewhere may hold anything
 *  there); data that has none is earlier data. */
export function loadedList(kept: unknown): string[] {
  const l = Array.isArray(kept)
    ? uniq(kept.filter((x): x is string => typeof x === "string" && !!x))
    : [];
  return l.length ? l : [EARLIER];
}

/** The parts as kept, when they can be gone by: well formed, of names the
 *  list has, in step with each other and within the lists. */
function readParts(kept: unknown, listed: string[], lengths: number[]): Part[] | null {
  if (!Array.isArray(kept) || !kept.length) return null;
  const last = lengths.map(() => 0);
  for (const p of kept) {
    if (!Array.isArray(p) || p.length !== lengths.length + 1) return null;
    if (typeof p[0] !== "string" || !listed.includes(p[0])) return null;
    for (let c = 0; c < lengths.length; c++) {
      const n = p[c + 1];
      if (!Number.isInteger(n) || n < last[c] || n > lengths[c]) return null;
      last[c] = n;
    }
  }
  return kept as Part[];
}
/** …or what stands in for them: one file is all of the data; of several
 *  nothing is known. */
const partsOf = (kept: unknown, listed: string[], lengths: number[]): Part[] =>
  readParts(kept, listed, lengths) ||
  (listed.length === 1 ? [[listed[0], ...lengths.map(() => 0)]] : []);

/** One loaded list and each picked file's list of the same kind. */
interface Reading {
  loaded: any[] | undefined;
  files: (any[] | undefined)[];
  /** what a next cycle keeps of an entry */
  name: (x: any) => string;
  /** the whole entry */
  entry: (x: any) => string;
}

function takeOrder(readings: Reading[], kept: unknown, keptParts: unknown, names: string[]): Take {
  const listed = loadedList(kept);
  const slot = names.map((n) => listed.indexOf(n));
  const stands = names.map(() => -1);
  const open = listed.map((_, e) => e).filter((e) => !slot.includes(e));
  const free = names.map((_, i) => i).filter((i) => slot[i] < 0);
  if (open.length && free.length) {
    const lists = readings.map((r) => r.loaded || []);
    const parts = partsOf(
      keptParts,
      listed,
      lists.map((l) => l.length),
    );
    // what each open entry brought, list by list (keys of two lists kept
    // apart); where its first stretch ends and its last one; and its later
    // stretches (a package merged again: what its newer copies brought)
    type Brought = {
      names: Set<string>;
      entries: Set<string>;
      ends: number[];
      firstEnds: number[];
      later: [number, number][][];
    };
    const brought = new Map<number, Brought>();
    parts.forEach((p, j) => {
      const e = listed.indexOf(p[0]);
      if (!open.includes(e)) return;
      const again = brought.has(e);
      const b = brought.get(e) || {
        names: new Set<string>(),
        entries: new Set<string>(),
        ends: [],
        firstEnds: [],
        later: readings.map(() => []),
      };
      brought.set(e, b);
      readings.forEach((r, c) => {
        const from = p[c + 1] as number;
        const to = j + 1 < parts.length ? (parts[j + 1][c + 1] as number) : lists[c].length;
        for (let i = from; i < to; i++) {
          b.names.add(`${c}:${r.name(lists[c][i])}`);
          b.entries.add(`${c}:${r.entry(lists[c][i])}`);
        }
        b.ends[c] = to;
        if (again) b.later[c].push([from, to]);
        else b.firstEnds[c] = to;
      });
    });
    // where each loaded name first is, to tell what the lists held by then
    const first = readings.map((r, c) => {
      const at = new Map<string, number>();
      lists[c].forEach((x, i) => {
        const k = r.name(x);
        if (!at.has(k)) at.set(k, i);
      });
      return at;
    });
    // How well a free file fits an open entry — the share of the names the
    // entry brought that it holds, of the entries, and of its own names that
    // the lists held by the end of the entry's last stretch (the file that
    // brought it had them all there) — or nothing, below LOADED_SHARE in the
    // first or last. Ahead of those, whether nearly all its own names are the
    // entry's own: in the lists by the end of its FIRST stretch, or brought
    // by one of its later ones. A package merged again has a last stretch
    // after the packages loaded since; a bigger file that holds it and much
    // else passes the last gate for it then, but its own names are not its.
    type Fit = [number, number, number, number];
    const fit = new Map<string, Fit>();
    for (const i of free) {
      const mine = readings.map((r) => new Set((r.files[i] || []).map(r.name)));
      const whole = readings.map((r) => new Set((r.files[i] || []).map(r.entry)));
      const size = mine.reduce((n, m) => n + m.size, 0);
      if (!size) continue;
      const has = (set: Set<string>[], k: string) => {
        const c = k.indexOf(":");
        return set[+k.slice(0, c)].has(k.slice(c + 1));
      };
      for (const [e, b] of brought) {
        if (!b.names.size) continue;
        let held = 0;
        for (const k of b.names) if (has(mine, k)) held++;
        if (held < LOADED_SHARE * b.names.size) continue;
        let there = 0;
        mine.forEach((m, c) => {
          for (const k of m) if ((first[c].get(k) ?? Infinity) < b.ends[c]) there++;
        });
        if (there < LOADED_SHARE * size) continue;
        let same = 0;
        for (const k of b.entries) if (has(whole, k)) same++;
        let its = 0;
        mine.forEach((m, c) => {
          for (const k of m) {
            const at = first[c].get(k) ?? Infinity;
            if (at < b.firstEnds[c] || b.later[c].some(([f, t]) => at >= f && at < t)) its++;
          }
        });
        fit.set(`${i}:${e}`, [
          its >= LOADED_SHARE * size ? 1 : 0,
          held / b.names.size,
          same / b.entries.size,
          there / size,
        ]);
      }
    }
    // The best fit overall: the most files whose own names are the entry's
    // own, then the most of the names, of the entries, of the files' own
    // names. Of equal fits, the one that leaves the earlier
    // entry open stays — a file as it was loaded holds every entry of its own
    // stretch and can hold every entry of an earlier one, never of a later
    // one — then the file picked first.
    const better = (a: Fit, b: Fit) => {
      for (let n = 0; n < 4; n++) if (Math.abs(a[n] - b[n]) > 1e-9) return a[n] > b[n];
      return false;
    };
    const entries = [...brought.keys()]
      .filter((e) => free.some((i) => fit.has(`${i}:${e}`)))
      .sort((a, b) => a - b);
    const fitting = free.filter((i) => entries.some((e) => fit.has(`${i}:${e}`)));
    type Best = { score: Fit; pairs: [number, number][] };
    const seen = new Map<string, Best>();
    const best = (at: number, used: number[]): Best => {
      if (at === entries.length) return { score: [0, 0, 0, 0], pairs: [] };
      const key = `${at}|${used.join()}`;
      const known = seen.get(key);
      if (known) return known;
      const e = entries[at];
      let top = best(at + 1, used);
      for (const i of fitting) {
        const f = fit.get(`${i}:${e}`);
        if (!f || used.includes(i)) continue;
        const rest = best(
          at + 1,
          [...used, i].sort((a, b) => a - b),
        );
        const mine: Best = {
          score: [
            rest.score[0] + f[0],
            rest.score[1] + f[1],
            rest.score[2] + f[2],
            rest.score[3] + f[3],
          ],
          pairs: [[i, e], ...rest.pairs],
        };
        if (better(mine.score, top.score)) top = mine;
      }
      seen.set(key, top);
      return top;
    };
    if (fitting.length <= 12) for (const [i, e] of best(0, []).pairs) stands[i] = e;
    else {
      // (more look-alikes than anyone picks: the best fits first, one by one)
      const pairs = [...fit.entries()]
        .map(([k, f]) => ({ i: +k.split(":")[0], e: +k.split(":")[1], f }))
        .sort((a, b) => (better(a.f, b.f) ? -1 : better(b.f, a.f) ? 1 : a.e - b.e || a.i - b.i));
      const taken = new Set<number>();
      for (const { i, e } of pairs) {
        if (stands[i] >= 0 || taken.has(e)) continue;
        stands[i] = e;
        taken.add(e);
      }
    }
  }
  const place = (i: number) => (slot[i] >= 0 ? slot[i] : stands[i] >= 0 ? stands[i] : Infinity);
  const order = names.map((_, i) => i).sort((a, b) => place(a) - place(b) || a - b);
  return { order, stands: order.map((i) => stands[i]) };
}

const nameKey = (x: any) => up(x?.name);
const fixEntry = (x: any) => `${up(x?.name)}|${x?.type}|${x?.lat}|${x?.lon}`;
const whole = (x: any) => JSON.stringify(x);
/** A STAR without its validity numbers: MOPIL9ExLORNI1E → MOPILxLORNI. */
const starFamily = (x: any) =>
  `${up(x?.airport)}|${up(x?.runway)}|${up(x?.name).replace(/\d+[A-Z]?(?=X|$)/g, "")}`;

/** The order to take picked sector files in, given the loaded sector data,
 *  the loaded file list and the parts kept with it. */
export function sctTake(
  loaded: SctData,
  kept: unknown,
  keptParts: unknown,
  files: { name: string; data: SctData }[],
): Take {
  const read = (
    pick: (d: SctData) => any[],
    name: (x: any) => string,
    entry: (x: any) => string,
  ): Reading => ({ loaded: pick(loaded), files: files.map((f) => pick(f.data)), name, entry });
  return takeOrder(
    [
      read((d) => d.waypoints, nameKey, fixEntry),
      read((d) => d.airports, nameKey, fixEntry),
      read((d) => d.runways, runwayKey, whole),
    ],
    kept,
    keptParts,
    files.map((f) => f.name),
  );
}

/** The same for ESE files, known by their positions and STARs (COPX and
 *  gates have no name a next cycle keeps; a file of sectors only is new). */
export function eseTake(
  loaded: EseData,
  kept: unknown,
  keptParts: unknown,
  files: { name: string; data: EseData }[],
): Take {
  const read = (
    pick: (d: EseData) => any[],
    name: (x: any) => string,
    entry: (x: any) => string,
  ): Reading => ({ loaded: pick(loaded), files: files.map((f) => pick(f.data)), name, entry });
  return takeOrder(
    [
      read(
        (d) => d.positions,
        (x) => up(x?.callsign),
        whole,
      ),
      read((d) => d.stars, starFamily, starKey),
    ],
    kept,
    keptParts,
    files.map((f) => f.name),
  );
}

/** The loaded file names after a load: a REPLACE starts the list; a MERGE
 *  keeps it and adds the names it does not have — after the entry a file
 *  stands for (`stands`, as sctTake gave it for the files taken), so the list
 *  stays in the order of the packages; at the end otherwise. */
export function fileList(
  prev: unknown,
  add: string[],
  keep: boolean,
  stands: number[] = [],
): string[] {
  if (!keep) return uniq(add);
  const was = loadedList(prev);
  const beside = was.map(() => [] as string[]);
  const tail: string[] = [];
  add.forEach((n, j) => {
    if (was.includes(n) || tail.includes(n) || beside.some((l) => l.includes(n))) return;
    (beside[stands[j]] || tail).push(n);
  });
  return [...was.flatMap((n, e) => [n, ...beside[e]]), ...tail];
}

/** The parts after a load. `from` are the starts of the files taken, in the
 *  order taken (combineSct, combineEse); `lengths` those of the loaded lists
 *  BEFORE the load, which the parts kept so far are checked against.
 *
 *  For rule 2 a package stays ONE entry, whatever its copies were called: a
 *  few entries one cycle added, on their own, are a stretch any package's
 *  next file could hold. So what a merged file brought is kept under the
 *  entry it stood for (`stands`, as for fileList); and under a name the list
 *  has but that has no stretch of its own — a name written beside an entry
 *  by an earlier merge — under the entry it was written beside: the nearest
 *  one before it that has. That walk is made only where the starts are known
 *  from the top of the lists; in a list with names but no starts (a bundle
 *  from elsewhere) a name without a stretch is a file of its own. */
export function partList(
  prev: unknown,
  kept: unknown,
  lengths: number[],
  add: string[],
  from: number[][],
  keep: boolean,
  stands: number[] = [],
): Part[] {
  if (!keep) return add.map((n, j): Part => [n, ...from[j]]);
  const listed = loadedList(kept);
  const was = partsOf(prev, listed, lengths);
  const own = new Set(was.map((p) => p[0]));
  // (only where the starts are known from the top of the lists — as 7.15
  // keeps them: of a list with names but no starts, every name is a file)
  const known = was.length > 0 && was[0].slice(1).every((x) => x === 0);
  const home = (n: string) => {
    if (!known) return n;
    let e = listed.indexOf(n);
    while (e > 0 && !own.has(listed[e])) e--;
    return e >= 0 && own.has(listed[e]) ? listed[e] : n;
  };
  return [...was, ...add.map((n, j): Part => [listed[stands[j]] || home(n), ...from[j]])];
}

// ---------- what sb:meta says, and of which lists ----------
/** The lengths of the lists of a kind, as sb:meta keeps them (sctEnd / eseEnd)
 *  with the names and starts written for those lists. For ESE data also how
 *  many FIR lines carry a sector number: a build before 7.12.0 that loads
 *  the same file again stores lists of the same lengths, but none of its
 *  lines has a number. */
const size = (l: unknown) => (Array.isArray(l) ? l.length : 0);
export const sctLengths = (d: Partial<SctData> | null | undefined): number[] => [
  size(d?.waypoints),
  size(d?.airports),
  size(d?.runways),
];
export const eseLengths = (d: Partial<EseData> | null | undefined): number[] => [
  size(d?.positions),
  size(d?.stars),
  size(d?.copx),
  size(d?.gates),
  Object.keys(d?.firBounds || {}).length,
  Object.values(d?.firBounds || {})
    .flat()
    .filter((sg) => Array.isArray(sg) && sg.length > 6).length,
];

/** sb:meta as it can be gone by for these lists. The file names and starts of
 *  a kind were written with lists of the lengths kept beside them; lists of
 *  other lengths are not the ones they speak of — 7.14.0 loads a file and
 *  leaves those fields as they are, an import can be stored in part — and the
 *  kind is then earlier data: no names, no starts, and for ESE data no mark
 *  either (a build before 7.12.0 loads the old shape and leaves the mark as
 *  it is — the count of numbered FIR lines tells it even where the lengths
 *  stay: oldEse then goes by what it sees, as for any data without it).
 *  (No lengths kept: nothing to check, as before they were.) */
export function metaFor(
  meta: unknown,
  sct: Partial<SctData> | null | undefined,
  ese: Partial<EseData> | null | undefined,
): any {
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) return meta;
  const m: any = { ...meta };
  const other = (end: unknown, now: number[]) =>
    end !== undefined &&
    !(Array.isArray(end) && end.length === now.length && end.every((n, i) => n === now[i]));
  if (other(m.sctEnd, sctLengths(sct)))
    for (const f of ["sctFiles", "sctParts", "sctEnd"]) delete m[f];
  if (other(m.eseEnd, eseLengths(ese)))
    for (const f of ["eseFiles", "eseParts", "eseEnd", "eseGen"]) delete m[f];
  return m;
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

/** Characters a value takes in storage. */
export const storedChars = (v: unknown) => JSON.stringify(v ?? null).length;
