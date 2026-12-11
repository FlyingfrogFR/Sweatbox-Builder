// PORT-ONLY tests for the PREVIEW tray's SEP tool (src/sim/measure.ts): the
// distance between two aircraft of the replay, now and at their closest, and
// the loss of the separation minimum in force. Nothing here touches the
// generators.
import { describe, it, expect } from "vitest";
import {
  simulate,
  probeConflicts,
  sample,
  distNM,
  onRouteEnd,
  type Track,
} from "../src/sim/engine";
import {
  pairSeries,
  measureAt,
  closestEver,
  worstLoss,
  pickForMeasure,
  dropPair,
  keepKnown,
  aircraftKeys,
  callsignOf,
  NO_MEASURE,
  MAX_PAIRS,
  type MeasureState,
  type PairSeries,
} from "../src/sim/measure";

// Made-up points: a west→east line along 45°N and a north→south line across it.
const W = { name: "WEST", lat: 45, lon: 0, alt: null },
  X = { name: "CROSS", lat: 45, lon: 1, alt: null },
  E_ = { name: "EAST", lat: 45, lon: 2, alt: null },
  N = { name: "NORTH", lat: 45.7, lon: 1, alt: null },
  S = { name: "SOUTH", lat: 44.3, lon: 1, alt: null };
const fly = (o: any, pts: any[], dt = 2) =>
  simulate(
    { type: "A320", alt: 35000, hdg: NaN, start: 0, filedTas: 450, reqAlt: null, ...o },
    { pts },
    { dt },
  );
// One aircraft eastbound, one southbound, both 51 NM from CROSS at the start:
// they meet there.
const eastbound = (o: any = {}, dt = 2) => fly({ lat: 45, lon: -0.2, ...o }, [W, X, E_], dt);
const southbound = (o: any = {}, dt = 2) => fly({ lat: 45.85, lon: 1, ...o }, [N, X, S], dt);
// A track written by hand: one point per step.
const made = (t0: number, dt: number, pts: [number, number, number][], endStep = -1): Track => ({
  t0,
  dt,
  n: pts.length,
  endStep,
  lat: Float32Array.from(pts.map((p) => p[0])),
  lon: Float32Array.from(pts.map((p) => p[1])),
  alt: Float32Array.from(pts.map((p) => p[2])),
  hdg: new Float32Array(pts.length),
  gs: new Float32Array(pts.length).fill(420),
  wp: new Uint16Array(pts.length),
});

// The engine's own sampling, written out again: every 4 s on the scenario
// clock, the nearest track step, only while both are on their routes.
const reference = (ta: Track, tb: Track) => {
  const rows: { t: number; d: number; dAlt: number }[] = [];
  const T = Math.max(ta.t0 + ta.n * ta.dt, tb.t0 + tb.n * tb.dt);
  for (let t = 0; t <= T; t += 4) {
    if (t < ta.t0 || t > onRouteEnd(ta) || t < tb.t0 || t > onRouteEnd(tb)) continue;
    const i = Math.min(ta.n - 1, Math.round((t - ta.t0) / ta.dt)),
      j = Math.min(tb.n - 1, Math.round((t - tb.t0) / tb.dt));
    rows.push({
      t,
      d: Math.fround(distNM(ta.lat![i], ta.lon![i], tb.lat![j], tb.lon![j])),
      dAlt: Math.fround(Math.abs(ta.alt![i] - tb.alt![j])),
    });
  }
  return rows;
};
// What measureAt must say at time t, from those rows alone.
const expected = (
  rows: ReturnType<typeof reference>,
  t: number,
  latSep: number,
  vertSep: number,
) => {
  const last = rows[rows.length - 1];
  if (t > last.t) return { closest: null, loss: null, lost: false };
  const ahead = rows.filter((r) => r.t >= t),
    bad = ahead.filter((r) => r.d < latSep && r.dAlt < vertSep);
  const least = (l: typeof rows) => l.reduce((m, r) => (r.d < m.d ? r : m), l[0]);
  const near = rows[Math.min(rows.length - 1, Math.max(0, Math.round((t - rows[0].t) / 4)))];
  return {
    closest: least(ahead),
    loss: bad.length ? { at: bad[0].t, worst: least(bad) } : null,
    lost: near.d < latSep && near.dAlt < vertSep,
  };
};
const plain = (c: any) => (c ? { t: c.t, d: c.d, dAlt: c.dAlt } : null);

// A spread of pairs: same level, levels apart both ways round, starts on and
// off the 4 s grid, another track step, a route that ends first, and one
// aircraft descending through the other's level after they have crossed.
const PAIRS: [string, Track, Track][] = [
  ["same level", eastbound(), southbound()],
  ["second 2000 ft above", eastbound(), southbound({ alt: 37000 })],
  ["second 2000 ft below", eastbound(), southbound({ alt: 33000 })],
  ["exactly 1000 ft apart", eastbound(), southbound({ alt: 36000 })],
  ["starts 6 s and 18 s", eastbound({ start: 0.1 }), southbound({ start: 0.3 })],
  ["starts 75 s apart", eastbound({ start: 1.25 }), southbound()],
  ["3 s track steps", eastbound({ start: 0.1 }, 3), southbound({}, 3)],
  ["mixed track steps", eastbound({}, 2), southbound({ start: 0.05 }, 5)],
  ["the second route ends at CROSS", eastbound(), fly({ lat: 45.85, lon: 1 }, [N, X])],
  ["the first route ends at CROSS", fly({ lat: 45, lon: -0.2 }, [W, X]), southbound()],
  [
    // they cross about 1650 ft apart; 20 s later the second one has come
    // down to within 1000 ft, 3.6 NM away
    "descending through the other's level",
    eastbound(),
    fly({ lat: 45.85, lon: 1, alt: 37500, reqAlt: { fix: "DOWN", alt: 33000 } }, [
      N,
      X,
      { name: "DOWN", lat: 45 - 14 / 60, lon: 1, alt: null },
      S,
    ]),
  ],
  ["in trail, one minute apart", eastbound(), eastbound({ start: 1 })],
];

describe("pairSeries — two tracks over the time both are on their routes", () => {
  for (const [name, a, b] of PAIRS)
    it(`${name}: every sample is the engine's`, () => {
      const s = pairSeries(a, b)!,
        rows = reference(a, b);
      expect(rows.length).toBeGreaterThan(10);
      expect([s.t0, s.t1, s.d.length]).toEqual([rows[0].t, rows[rows.length - 1].t, rows.length]);
      expect(Array.from(s.d)).toEqual(rows.map((r) => r.d));
      expect(Array.from(s.dAlt)).toEqual(rows.map((r) => r.dAlt));
      // either way round
      const r = pairSeries(b, a)!;
      expect(Array.from(r.d)).toEqual(Array.from(s.d));
      expect(Array.from(r.dAlt)).toEqual(Array.from(s.dAlt));
    });

  it("is null for an aircraft that never flies, and for two that are never up together", () => {
    const a = eastbound();
    expect(pairSeries(a, { t0: 0, dt: 2, n: 0, endStep: -1 })).toBe(null);
    expect(pairSeries(a, southbound({ start: 600 }))).toBe(null); // starts 10 h later
  });

  it("a single common sample is a series of one, ending there", () => {
    // on their routes together at second 8 only
    const a = made(0, 2, [
      [45, 0, 9000],
      [45, 0.01, 9000],
      [45, 0.02, 9000],
      [45, 0.03, 9000],
      [45, 0.04, 9000],
    ]);
    const b = made(8, 2, [
      [45.1, 0.04, 9000],
      [45.1, 0.05, 9000],
      [45.1, 0.06, 9000],
    ]);
    const s = pairSeries(a, b)!;
    expect([s.t0, s.t1, s.d.length]).toEqual([8, 8, 1]);
    expect(closestEver(s)).toEqual({ t: 8, d: s.d[0], dAlt: 0, atEnd: true });
  });

  it("closest[k] is the smallest distance from k on — the earlier sample on a tie", () => {
    const s = pairSeries(eastbound(), southbound())!;
    for (let k = 0; k < s.d.length; k += 7) {
      let best = k;
      for (let j = k; j < s.d.length; j++) if (s.d[j] < s.d[best]) best = j;
      expect(s.closest[k]).toBe(best);
    }
    // two aircraft that do not move: every distance ties, each sample is its own closest
    const still = (lon: number) =>
      made(
        0,
        2,
        Array.from({ length: 40 }, () => [45, lon, 9000] as [number, number, number]),
      );
    const t = pairSeries(still(0), still(0.1))!;
    expect(Array.from(t.closest)).toEqual(Array.from(t.closest, (_, k) => k));
    expect(closestEver(t).t).toBe(t.t0);
    expect(closestEver(t).atEnd).toBeUndefined();
    // …and the worst of a loss that never changes is its first sample
    expect(worstLoss(t, 50, 1000)!.t).toBe(t.t0);
    expect(measureAt(t, t.t0 + 20, { latSep: 50, vertSep: 1000 })!.loss!.worst.t).toBe(t.t0 + 20);
    // a distance equal to the minimum is separated: the minimum is lost below it
    expect(worstLoss(t, t.d[0], 1000)).toBe(null);
    expect(worstLoss(t, t.d[0] + 0.001, 1000)).not.toBe(null);
  });
});

describe("measureAt — the pair now, and what is coming", () => {
  const a = eastbound(),
    b = southbound();
  const s = pairSeries(a, b)!;
  const ever = closestEver(s);

  it("now is the distance between the two as the scope draws them", () => {
    const t = s.t0 + 61; // between two samples
    const m = measureAt(s, t)!;
    const pa = sample(a, t)!,
      pb = sample(b, t)!;
    expect(m.d).toBeCloseTo(distNM(pa.lat, pa.lon, pb.lat, pb.lon), 6);
    expect(m.dAlt).toBeCloseTo(Math.abs(pa.alt - pb.alt), 6);
    expect(m.brg).toBeGreaterThan(0);
    expect(m.brg).toBeLessThan(90); // the southbound one is to the north-east
    // the level difference has no sign, whichever aircraft is the higher
    const up = pairSeries(a, southbound({ alt: 37000 }))!,
      down = pairSeries(a, southbound({ alt: 33000 }))!;
    expect(measureAt(up, t)!.dAlt).toBeCloseTo(2000, 3);
    expect(measureAt(down, t)!.dAlt).toBeCloseTo(2000, 3);
  });

  for (const [name, ta, tb] of PAIRS)
    it(`${name}: closest, loss and "lost now" follow the samples at every moment`, () => {
      const sr = pairSeries(ta, tb)!,
        rows = reference(ta, tb);
      // before the first sample, on samples, between them, at the last one, after it
      const times = [sr.t0 - 3, sr.t0 - 0.5, sr.t0, sr.t0 + 1, sr.t0 + 2, sr.t0 + 3.9, sr.t0 + 61];
      for (let t = sr.t0 + 90; t < sr.t1; t += 37.3) times.push(t);
      times.push(sr.t1 - 4, sr.t1 - 0.1, sr.t1, sr.t1 + 0.5, sr.t1 + 9);
      let seen = 0;
      for (const [latSep, vertSep] of [
        [5, 1000],
        [3, 1000],
        [5, 2001],
      ])
        for (const t of times) {
          const m = measureAt(sr, t, { latSep, vertSep });
          if (!m) continue; // one of the two is not flying at t
          seen++;
          const want = expected(rows, t, latSep, vertSep);
          expect(plain(m.closest), `closest at ${t}`).toEqual(plain(want.closest));
          expect(m.lost, `lost at ${t} for ${latSep} NM / ${vertSep} ft`).toBe(want.lost);
          expect(
            m.loss && { at: m.loss.at, worst: plain(m.loss.worst) },
            `loss at ${t} for ${latSep} NM / ${vertSep} ft`,
          ).toEqual(want.loss && { at: want.loss.at, worst: plain(want.loss.worst) });
          if (m.closest) expect(m.closest.t).toBeGreaterThanOrEqual(t);
          if (m.loss) expect(m.loss.at).toBeGreaterThanOrEqual(t);
        }
      expect(seen).toBeGreaterThan(30);
    });

  it("is null while either aircraft is not flying; nothing ahead once a route has ended", () => {
    expect(measureAt(s, -10)).toBe(null);
    const late = pairSeries(a, southbound({ start: 2 }))!;
    expect(measureAt(late, 60)).toBe(null); // the second one starts at 120 s
    // both still drawn after a route has ended: a distance, nothing judged
    const tail = measureAt(s, s.t1 + 8, { latSep: 5, vertSep: 1000 })!;
    expect(tail.d).toBeGreaterThan(0);
    expect([tail.closest, tail.loss, tail.lost]).toEqual([null, null, false]);
  });

  it("the two minima are told apart, and each pair of minima has its own answer", () => {
    // same level, crossing at CROSS: lost at 5 NM, lost later (or as late) at 3 NM
    const five = measureAt(s, s.t0, { latSep: 5, vertSep: 1000 })!.loss!,
      three = measureAt(s, s.t0, { latSep: 3, vertSep: 1000 })!.loss!;
    expect(ever.d).toBeLessThan(3);
    expect(three.at).toBeGreaterThan(five.at);
    expect(measureAt(s, s.t0, { latSep: 5, vertSep: 1000 })!.loss!.at).toBe(five.at); // asked again
    // "lost now" is the sample nearest to now: a second before the loss starts
    // it is already that sample, three seconds before it is still the one before
    expect(measureAt(s, five.at - 1, { latSep: 5, vertSep: 1000 })!.lost).toBe(true);
    expect(measureAt(s, five.at - 3, { latSep: 5, vertSep: 1000 })!.lost).toBe(false);
    // exactly 1000 ft apart is separated; 2000 ft apart is a loss only against a 2001 ft minimum
    const k1 = pairSeries(a, southbound({ alt: 36000 }))!;
    expect(measureAt(k1, k1.t0, { latSep: 5, vertSep: 1000 })!.loss).toBe(null);
    const k2 = pairSeries(a, southbound({ alt: 37000 }))!;
    expect(measureAt(k2, k2.t0, { latSep: 5, vertSep: 1000 })!.loss).toBe(null);
    expect(measureAt(k2, k2.t0, { latSep: 5, vertSep: 2001 })!.loss).not.toBe(null);
    expect(measureAt(k2, k2.t0, { latSep: 5, vertSep: 1000 })!.loss).toBe(null); // and still none
    // once the loss is behind, none is ahead
    expect(measureAt(s, ever.t + 300, { latSep: 5, vertSep: 1000 })!.loss).toBe(null);
  });

  it("a loss that is not at the closest point: the pair crosses 2000 ft apart, then one descends through", () => {
    const [, ta, tb] = PAIRS.find((p) => p[0] === "descending through the other's level")!;
    const sr = pairSeries(ta, tb)!,
      c = closestEver(sr),
      w = worstLoss(sr, 5, 1000);
    // the closest approach is not a loss…
    expect(c.d).toBeLessThan(1);
    expect(c.dAlt).toBeGreaterThanOrEqual(1500);
    // …but the engine lists the pair, and the tool says the same
    const list = probeConflicts([ta, tb], { latSep: 5, vertSep: 1000 });
    expect(list.length).toBeGreaterThan(0);
    expect(w).not.toBe(null);
    const worstRow = list.reduce((m: any, r: any) => (r.minD < m.minD ? r : m), list[0]);
    expect(w!.t).toBe(worstRow.tMin);
    expect(w!.d).toBeCloseTo(worstRow.minD, 4);
    expect(w!.dAlt).toBeCloseTo(worstRow.dAlt, 2);
    expect(w!.t).not.toBe(c.t);
    const m = measureAt(sr, sr.t0, { latSep: 5, vertSep: 1000 })!;
    expect(m.loss!.at).toBe(list[0].t1);
    expect(plain(m.loss!.worst)).toEqual(plain(w));
  });

  it("reads the SEPARATION list's own figures for every pair it lists", () => {
    let listed = 0;
    for (const [name, ta, tb] of PAIRS)
      for (const latSep of [3, 5]) {
        const list = probeConflicts([ta, tb], { latSep, vertSep: 1000 }),
          sr = pairSeries(ta, tb)!,
          w = worstLoss(sr, latSep, 1000);
        expect(w === null, `${name} at ${latSep} NM`).toBe(list.length === 0);
        if (!list.length) continue;
        listed++;
        // each row starts where the tool says the next loss starts
        for (const row of list) {
          const m = measureAt(sr, row.t1, { latSep, vertSep: 1000 })!;
          expect(m.loss!.at, `${name} at ${latSep} NM`).toBe(row.t1);
          expect(m.lost).toBe(true);
        }
        const worstRow = list.reduce((m: any, r: any) => (r.minD < m.minD ? r : m), list[0]);
        expect(w!.t).toBe(worstRow.tMin);
        expect(w!.d).toBeCloseTo(worstRow.minD, 4);
        expect(w!.dAlt).toBeCloseTo(worstRow.dAlt, 2);
      }
    expect(listed).toBeGreaterThan(6);
  });

  it("flags a closest point that is only where a route ends, the two still closing", () => {
    // the first aircraft's route ends at CROSS as the other arrives there
    const [, ta, tb] = PAIRS.find((p) => p[0] === "the first route ends at CROSS")!;
    const sr: PairSeries = pairSeries(ta, tb)!;
    const n = sr.d.length;
    expect(sr.d[n - 1]).toBeLessThan(sr.d[n - 2]);
    expect(closestEver(sr).atEnd).toBe(true);
    expect(measureAt(sr, sr.t0)!.closest!.atEnd).toBe(true);
    // a pair that has passed its closest point is not flagged, even at the last sample
    expect(closestEver(s).atEnd).toBeUndefined();
    expect(measureAt(s, s.t1)!.closest!.atEnd).toBeUndefined();
  });
});

describe("pickForMeasure — which pairs are measured", () => {
  const pick = (st: MeasureState, ...cs: string[]) => cs.reduce(pickForMeasure, st);

  it("the first click holds an aircraft, the second makes the pair", () => {
    const one = pick(NO_MEASURE, "AFR1");
    expect(one).toEqual({ pairs: [], first: "AFR1" });
    expect(pick(one, "BAW2")).toEqual({ pairs: [["AFR1", "BAW2"]], first: null });
  });
  it("the same aircraft again lets go of it", () => {
    expect(pick(NO_MEASURE, "AFR1", "AFR1")).toEqual(NO_MEASURE);
  });
  it("a pair picked again, in either order, is removed", () => {
    const st = pick(NO_MEASURE, "AFR1", "BAW2", "EZY3", "AFR1");
    expect(st.pairs).toEqual([
      ["AFR1", "BAW2"],
      ["EZY3", "AFR1"],
    ]);
    expect(pick(st, "BAW2", "AFR1").pairs).toEqual([["EZY3", "AFR1"]]);
  });
  it(`keeps ${MAX_PAIRS} pairs: the oldest goes`, () => {
    let st = NO_MEASURE;
    for (let k = 0; k <= MAX_PAIRS; k++) st = pick(st, "LEAD", `AC${k}`);
    expect(st.pairs).toHaveLength(MAX_PAIRS);
    expect(st.pairs[0]).toEqual(["LEAD", "AC1"]);
    expect(st.pairs[MAX_PAIRS - 1]).toEqual(["LEAD", `AC${MAX_PAIRS}`]);
  });
  it("an empty key changes nothing", () => {
    const one = pick(NO_MEASURE, "AFR1");
    expect(pickForMeasure(one, "")).toBe(one);
  });
  it("dropPair removes one pair, in either order, and leaves a pick in progress", () => {
    const st = { pairs: pick(NO_MEASURE, "A", "B", "C", "D").pairs, first: "E" };
    expect(dropPair(st, "B", "A")).toEqual({ pairs: [["C", "D"]], first: "E" });
  });
  it("keepKnown drops what the scenario no longer has, and nothing else", () => {
    const st = { pairs: pick(NO_MEASURE, "A", "B", "C", "D").pairs, first: "E" };
    expect(keepKnown(st, new Set(["A", "B", "C", "D", "E"]))).toBe(st);
    expect(keepKnown(st, new Set(["A", "B", "C"]))).toEqual({ pairs: [["A", "B"]], first: null });
  });
  it("two aircraft of the same callsign have their own keys and can be measured against each other", () => {
    const keys = aircraftKeys(["AFR101", "EZY33", "AFR101", "AFR101"]);
    expect(new Set(keys).size).toBe(4);
    expect(keys[0]).toBe("AFR101");
    expect(keys.map(callsignOf)).toEqual(["AFR101", "EZY33", "AFR101", "AFR101"]);
    expect(pick(NO_MEASURE, keys[0], keys[2]).pairs).toEqual([[keys[0], keys[2]]]);
    // the keys of the others do not move when one is added after them
    expect(aircraftKeys(["AFR101", "EZY33", "AFR101", "AFR101", "BAW7"]).slice(0, 4)).toEqual(keys);
  });
});
