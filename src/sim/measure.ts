// measure.ts — the PREVIEW tray's SEP tool: the distance between two aircraft
// of the replay, now and at their closest from now on. It reads the tracks the
// engine already flew, so "closest" is not a projection of the present
// vectors: it is what happens on the routes as written, if nobody intervenes.
//
// Pure: no drawing, no React. Everything ahead is sampled exactly as the
// engine's probeConflicts samples (every 4 s on the scenario clock, nearest
// track step, only while both aircraft are on their routes), so a pair listed
// under SEPARATION loses its minimum at the same second here, and the worst
// of a loss reads the same figures.
//
// Two different things are told apart: the CLOSEST the two get (lateral
// distance alone, whatever the levels) and a LOSS (both minima infringed at
// once). A pair can cross 2000 ft apart and lose separation a minute later
// while one descends through the other's level. A pair can also lose it
// twice: losses are split as probeConflicts splits its rows (two clean
// samples between two infringing ones are bridged, three end the loss), and
// what is said of "the next loss" is about that one alone.
import { sample, distNM, bearing, onRouteEnd, type Track } from "./engine";

const STEP = 4;

export interface PairSeries {
  ta: Track;
  tb: Track;
  /** First and last sampled second with both aircraft on their routes. */
  t0: number;
  t1: number;
  /** Lateral distance (NM) and altitude difference (ft) every 4 s from t0
   *  (doubles: the engine compares doubles, and ties must fall the same way). */
  d: Float64Array;
  dAlt: Float64Array;
  /** closest[k]: index of the smallest distance from sample k to the end. */
  closest: Int32Array;
  loss: Map<string, { next: Int32Array; worst: Int32Array; overall: number }>;
}
export interface Closest {
  d: number;
  dAlt: number;
  t: number;
  /** The series stops here with the two still closing: a route ends, the
   *  pair may get closer afterwards and nothing here knows. */
  atEnd?: boolean;
}
export interface Measure {
  /** Now, interpolated like the scope draws the two aircraft. */
  d: number;
  dAlt: number;
  /** Bearing from the first aircraft to the second, degrees true. */
  brg: number;
  /** The closest the two get from now on; null once a route has ended. */
  closest: Closest | null;
  /** The minimum in force, at the sample nearest to now: lost or not. */
  lost: boolean;
  /** The loss in progress, else the next one: when it starts (the nearest
   *  sample while lost), and the worst of what is left of THAT loss — the
   *  smallest distance while both minima are infringed. Null if none. */
  loss: { at: number; worst: Closest } | null;
}

const at = (tr: Track, t: number) => Math.min(tr.n - 1, Math.round((t - tr.t0) / tr.dt));

/** The distance between two tracks over the time both are on their routes;
 *  null when they never are at the same time. */
export function pairSeries(ta: Track, tb: Track): PairSeries | null {
  if (!ta || !tb || !ta.n || !tb.n) return null;
  const t0 = Math.ceil(Math.max(ta.t0, tb.t0) / STEP) * STEP,
    end = Math.min(onRouteEnd(ta), onRouteEnd(tb));
  if (!(end >= t0)) return null;
  const n = Math.floor((end - t0) / STEP) + 1,
    d = new Float64Array(n),
    dAlt = new Float64Array(n),
    closest = new Int32Array(n);
  for (let k = 0; k < n; k++) {
    const t = t0 + k * STEP,
      i = at(ta, t),
      j = at(tb, t);
    d[k] = distNM(ta.lat![i], ta.lon![i], tb.lat![j], tb.lon![j]);
    dAlt[k] = Math.abs(ta.alt![i] - tb.alt![j]);
  }
  // Ties keep the EARLIER sample, as probeConflicts does (it only moves on a
  // strictly smaller distance).
  closest[n - 1] = n - 1;
  for (let k = n - 2; k >= 0; k--) closest[k] = d[k] <= d[closest[k + 1]] ? k : closest[k + 1];
  return { ta, tb, t0, t1: t0 + (n - 1) * STEP, d, dAlt, closest, loss: new Map() };
}

/** For one pair of minima: next[k] is the first sample from k on with both
 *  infringed; worst[k] the sample with the smallest distance among the
 *  infringing ones from k on IN THAT LOSS (the earlier on a tie); overall the
 *  worst of every loss. -1 when there is none. */
function lossIndex(s: PairSeries, latSep: number, vertSep: number) {
  const key = latSep + "|" + vertSep;
  let ix = s.loss.get(key);
  if (!ix) {
    const n = s.d.length,
      next = new Int32Array(n),
      worst = new Int32Array(n);
    let nx = -1,
      w = -1,
      overall = -1;
    for (let k = n - 1; k >= 0; k--) {
      if (s.d[k] < latSep && s.dAlt[k] < vertSep) {
        // three clean samples or more before the next infringing one: that
        // one opened another loss, this sample closes an earlier one
        if (nx >= 0 && nx - k > 3) w = -1;
        nx = k;
        if (w < 0 || s.d[k] <= s.d[w]) w = k;
        if (overall < 0 || s.d[k] <= s.d[overall]) overall = k;
      }
      next[k] = nx;
      worst[k] = w;
    }
    s.loss.set(key, (ix = { next, worst, overall }));
  }
  return ix;
}
const point = (s: PairSeries, k: number): Closest => {
  const n = s.d.length,
    c: Closest = { d: s.d[k], dAlt: s.dAlt[k], t: s.t0 + k * STEP };
  if (k === n - 1 && (n === 1 || s.d[n - 1] < s.d[n - 2])) c.atEnd = true;
  return c;
};

/** The closest the pair gets over the whole time both are on their routes. */
export function closestEver(s: PairSeries): Closest {
  return point(s, s.closest[0]);
}
/** The worst of ALL the pair's losses of these minima over that time: the
 *  smallest distance while both are infringed. Null if there is no loss. */
export function worstLoss(s: PairSeries, latSep: number, vertSep: number): Closest | null {
  const w = lossIndex(s, latSep, vertSep).overall;
  return w < 0 ? null : { d: s.d[w], dAlt: s.dAlt[w], t: s.t0 + w * STEP };
}

/** The pair at scenario time t; null while either aircraft is not flying. */
export function measureAt(
  s: PairSeries,
  t: number,
  sep?: { latSep: number; vertSep: number },
): Measure | null {
  const a = sample(s.ta, t),
    b = sample(s.tb, t);
  if (!a || !b) return null;
  const out: Measure = {
    d: distNM(a.lat, a.lon, b.lat, b.lon),
    dAlt: Math.abs(a.alt - b.alt),
    brg: bearing(a.lat, a.lon, b.lat, b.lon),
    closest: null,
    lost: false,
    loss: null,
  };
  if (t > s.t1) return out;
  // the first sample at or after now
  const n = s.d.length,
    k = Math.max(0, Math.ceil((t - s.t0) / STEP));
  out.closest = point(s, s.closest[k]);
  if (sep) {
    const ix = lossIndex(s, sep.latSep, sep.vertSep),
      near = Math.min(n - 1, Math.max(0, Math.round((t - s.t0) / STEP)));
    out.lost = s.d[near] < sep.latSep && s.dAlt[near] < sep.vertSep;
    // while lost, the loss in progress — from the sample that says so, which
    // can be the one just behind now — else the next one ahead
    const from = out.lost ? Math.min(near, k) : k;
    if (ix.next[from] >= 0) {
      const w = ix.worst[from];
      out.loss = {
        at: s.t0 + ix.next[from] * STEP,
        worst: { d: s.d[w], dAlt: s.dAlt[w], t: s.t0 + w * STEP },
      };
    }
  }
  return out;
}

// ---------- which pairs are measured ----------
export const MAX_PAIRS = 6;
export interface MeasureState {
  /** Measured pairs, by aircraft key, oldest first. */
  pairs: [string, string][];
  /** The first aircraft of a pair being picked. */
  first: string | null;
}
export const NO_MEASURE: MeasureState = { pairs: [], first: null };
const same = (p: [string, string], x: string, y: string) =>
  (p[0] === x && p[1] === y) || (p[0] === y && p[1] === x);

/** One key per aircraft: its callsign, or callsign + NUL + n for the second
 *  and later aircraft of the same name (a scenario fault, but both can be
 *  told apart and measured). Pairs kept by key survive an edit. */
export function aircraftKeys(callsigns: string[]): string[] {
  const seen = new Map<string, number>();
  return callsigns.map((cs) => {
    const n = (seen.get(cs) || 0) + 1;
    seen.set(cs, n);
    return n === 1 ? cs : `${cs}\u0000${n}`;
  });
}
export const callsignOf = (key: string) => key.split("\u0000")[0];

/** One aircraft picked for the SEP tool: the first of a pair, or the second.
 *  Picking the first again lets go of it; a pair picked twice is removed;
 *  beyond MAX_PAIRS the oldest goes. */
export function pickForMeasure(state: MeasureState, key: string): MeasureState {
  if (!key) return state;
  if (state.first === null) return { ...state, first: key };
  if (state.first === key) return { ...state, first: null };
  const x = state.first;
  if (state.pairs.some((p) => same(p, x, key)))
    return { pairs: state.pairs.filter((p) => !same(p, x, key)), first: null };
  return {
    pairs: [...state.pairs, [x, key] as [string, string]].slice(-MAX_PAIRS),
    first: null,
  };
}
export function dropPair(state: MeasureState, x: string, y: string): MeasureState {
  return { ...state, pairs: state.pairs.filter((p) => !same(p, x, y)) };
}
/** Keep what still exists after the scenario was recomputed. */
export function keepKnown(state: MeasureState, keys: Set<string>): MeasureState {
  const pairs = state.pairs.filter((p) => keys.has(p[0]) && keys.has(p[1])),
    first = state.first !== null && keys.has(state.first) ? state.first : null;
  return pairs.length === state.pairs.length && first === state.first ? state : { pairs, first };
}
