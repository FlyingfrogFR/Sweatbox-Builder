// measure.ts — the PREVIEW tray's SEP tool: the distance between two aircraft
// of the replay, now and at their closest from now on. It reads the tracks the
// engine already flew, so "closest" is not a projection of the present
// vectors: it is what happens on the routes as written, if nobody intervenes.
//
// Pure: no drawing, no React. The closest approach is sampled exactly as the
// engine's probeConflicts samples (every 4 s on the scenario clock, nearest
// track step, only while both aircraft are on their routes), so a pair listed
// under SEPARATION reads the same figures here.
import { sample, distNM, bearing, onRouteEnd, type Track } from "./engine";

const STEP = 4;

export interface PairSeries {
  ta: Track;
  tb: Track;
  /** First and last sampled second with both aircraft on their routes. */
  t0: number;
  t1: number;
  /** Lateral distance (NM) and altitude difference (ft) every 4 s from t0. */
  d: Float32Array;
  dAlt: Float32Array;
  /** closest[k]: index of the smallest distance from sample k to the end. */
  closest: Int32Array;
  loss: Map<string, Int32Array>;
}
export interface Closest {
  d: number;
  dAlt: number;
  t: number;
}
export interface Measure {
  /** Now, interpolated like the scope draws the two aircraft. */
  d: number;
  dAlt: number;
  /** Bearing from the first aircraft to the second, degrees true. */
  brg: number;
  /** The closest the two get from now on; null once a route has ended. */
  closest: Closest | null;
  /** The next second (now included) both minima are infringed; null if never. */
  lossAt: number | null;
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
    d = new Float32Array(n),
    dAlt = new Float32Array(n),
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

/** nextLoss[k]: first sample from k on with both minima infringed, or -1. */
function lossIndex(s: PairSeries, latSep: number, vertSep: number): Int32Array {
  const key = latSep + "|" + vertSep;
  let nx = s.loss.get(key);
  if (!nx) {
    const n = s.d.length;
    nx = new Int32Array(n);
    let next = -1;
    for (let k = n - 1; k >= 0; k--) {
      if (s.d[k] < latSep && s.dAlt[k] < vertSep) next = k;
      nx[k] = next;
    }
    s.loss.set(key, nx);
  }
  return nx;
}

/** The closest the pair gets over the whole time both are on their routes. */
export function closestEver(s: PairSeries): Closest {
  const k = s.closest[0];
  return { d: s.d[k], dAlt: s.dAlt[k], t: s.t0 + k * STEP };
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
    lossAt: null,
  };
  if (t > s.t1) return out;
  // the first sample at or after now
  const k = Math.max(0, Math.ceil((t - s.t0) / STEP)),
    c = s.closest[k];
  out.closest = { d: s.d[c], dAlt: s.dAlt[c], t: s.t0 + c * STEP };
  if (sep) {
    const l = lossIndex(s, sep.latSep, sep.vertSep)[k];
    if (l >= 0) out.lossAt = s.t0 + l * STEP;
  }
  return out;
}

// ---------- which pairs are measured ----------
export const MAX_PAIRS = 6;
export interface MeasureState {
  /** Measured pairs, by callsign, oldest first. */
  pairs: [string, string][];
  /** The first aircraft of a pair being picked. */
  first: string | null;
}
export const NO_MEASURE: MeasureState = { pairs: [], first: null };
const same = (p: [string, string], x: string, y: string) =>
  (p[0] === x && p[1] === y) || (p[0] === y && p[1] === x);

/** One aircraft picked for the SEP tool: the first of a pair, or the second.
 *  Picking the first again lets go of it; a pair picked twice is removed;
 *  beyond MAX_PAIRS the oldest goes. */
export function pickForMeasure(state: MeasureState, callsign: string): MeasureState {
  if (!callsign) return state;
  if (state.first === null) return { ...state, first: callsign };
  if (state.first === callsign) return { ...state, first: null };
  const x = state.first;
  if (state.pairs.some((p) => same(p, x, callsign)))
    return { pairs: state.pairs.filter((p) => !same(p, x, callsign)), first: null };
  return {
    pairs: [...state.pairs, [x, callsign] as [string, string]].slice(-MAX_PAIRS),
    first: null,
  };
}
export function dropPair(state: MeasureState, x: string, y: string): MeasureState {
  return { ...state, pairs: state.pairs.filter((p) => !same(p, x, y)) };
}
/** Keep what still exists after the scenario was recomputed. */
export function keepKnown(state: MeasureState, callsigns: Set<string>): MeasureState {
  const pairs = state.pairs.filter((p) => callsigns.has(p[0]) && callsigns.has(p[1])),
    first = state.first !== null && callsigns.has(state.first) ? state.first : null;
  return pairs.length === state.pairs.length && first === state.first ? state : { pairs, first };
}
