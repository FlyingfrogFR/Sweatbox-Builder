// PORT-ONLY tests for the PREVIEW tray's SEP tool (src/sim/measure.ts): the
// distance between two aircraft of the replay, now and at their closest.
// Nothing here touches the generators.
import { describe, it, expect } from "vitest";
import { simulate, probeConflicts, sample, distNM, onRouteEnd } from "../src/sim/engine";
import {
  pairSeries,
  measureAt,
  closestEver,
  pickForMeasure,
  dropPair,
  keepKnown,
  NO_MEASURE,
  MAX_PAIRS,
  type MeasureState,
} from "../src/sim/measure";

// Made-up points: a west→east line along 45°N and a north→south line across it.
const W = { name: "WEST", lat: 45, lon: 0, alt: null },
  X = { name: "CROSS", lat: 45, lon: 1, alt: null },
  E_ = { name: "EAST", lat: 45, lon: 2, alt: null },
  N = { name: "NORTH", lat: 45.7, lon: 1, alt: null },
  S = { name: "SOUTH", lat: 44.3, lon: 1, alt: null };
const fly = (o: any, pts: any[]) =>
  simulate(
    { type: "A320", alt: 35000, hdg: NaN, start: 0, filedTas: 450, reqAlt: null, ...o },
    { pts },
    { dt: 2 },
  );
// One aircraft eastbound, one southbound, both 51 NM from CROSS at the start:
// they meet there.
const eastbound = (o: any = {}) => fly({ lat: 45, lon: -0.2, ...o }, [W, X, E_]);
const southbound = (o: any = {}) => fly({ lat: 45.85, lon: 1, ...o }, [N, X, S]);

describe("pairSeries — two tracks over the time both are on their routes", () => {
  it("covers exactly that time, on the engine's 4 s clock", () => {
    const a = eastbound(),
      b = southbound({ start: 2 });
    const s = pairSeries(a, b)!;
    expect(s.t0 % 4).toBe(0);
    expect(s.t0).toBeGreaterThanOrEqual(Math.max(a.t0, b.t0));
    expect(s.t0 - Math.max(a.t0, b.t0)).toBeLessThan(4);
    expect(s.t1).toBeLessThanOrEqual(Math.min(onRouteEnd(a), onRouteEnd(b)));
    expect(Math.min(onRouteEnd(a), onRouteEnd(b)) - s.t1).toBeLessThan(4);
    expect(s.d.length).toBe((s.t1 - s.t0) / 4 + 1);
  });

  it("is null for an aircraft that never flies, and for two that are never up together", () => {
    const a = eastbound();
    expect(pairSeries(a, { t0: 0, dt: 2, n: 0, endStep: -1 })).toBe(null);
    expect(pairSeries(a, southbound({ start: 600 }))).toBe(null); // starts 10 h later
  });

  it("closest[k] is the smallest distance from k on, the earlier one on a tie", () => {
    const s = pairSeries(eastbound(), southbound())!;
    for (let k = 0; k < s.d.length; k += 7) {
      let best = k;
      for (let j = k; j < s.d.length; j++) if (s.d[j] < s.d[best]) best = j;
      expect(s.closest[k]).toBe(best);
    }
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
  });

  it("before the closest point it names that point; after it, the pair is opening", () => {
    const before = measureAt(s, s.t0)!;
    expect(before.closest).toEqual(ever);
    expect(before.closest!.t).toBeGreaterThan(s.t0);
    const after = measureAt(s, ever.t + 60)!;
    // nothing closer is left: the closest from here on is the sample at "now"
    expect(after.closest!.t - (ever.t + 60)).toBeLessThan(4);
    expect(after.closest!.d).toBeGreaterThan(ever.d);
  });

  it("is null while either aircraft is not flying; no closest once a route has ended", () => {
    expect(measureAt(s, -10)).toBe(null);
    const late = pairSeries(a, southbound({ start: 2 }))!;
    expect(measureAt(late, 60)).toBe(null); // the second one starts at 120 s
    // both still drawn after the route of one has ended: a distance, nothing ahead
    const tail = measureAt(s, s.t1 + 8);
    if (tail) expect(tail.closest).toBe(null);
  });

  it("names the next loss of the minimum in force, and none when the levels keep them apart", () => {
    const same = measureAt(s, s.t0, { latSep: 5, vertSep: 1000 })!;
    expect(ever.d).toBeLessThan(5);
    expect(same.lossAt).not.toBe(null);
    expect(same.lossAt!).toBeLessThanOrEqual(ever.t);
    // the first sample under 5 NM, not before
    const k = (same.lossAt! - s.t0) / 4;
    expect(s.d[k]).toBeLessThan(5);
    expect(s.d[k - 1]).toBeGreaterThanOrEqual(5);
    // a tighter minimum is lost later, or not at all
    const tight = measureAt(s, s.t0, { latSep: 3, vertSep: 1000 })!;
    if (tight.lossAt !== null) expect(tight.lossAt).toBeGreaterThanOrEqual(same.lossAt!);
    // 2000 ft apart: never a loss, whatever the distance
    const apart = pairSeries(a, southbound({ alt: 37000 }))!;
    expect(measureAt(apart, apart.t0, { latSep: 5, vertSep: 1000 })!.lossAt).toBe(null);
    // once the loss is behind, none is ahead
    expect(measureAt(s, ever.t + 300, { latSep: 5, vertSep: 1000 })!.lossAt).toBe(null);
  });

  it("reads the same figures as the SEPARATION list for a pair that loses separation", () => {
    for (const latSep of [3, 5]) {
      const c = probeConflicts([a, b], { latSep, vertSep: 1000 });
      expect(c).toHaveLength(1);
      const m = measureAt(s, c[0].t1, { latSep, vertSep: 1000 })!;
      expect(m.lossAt).toBe(c[0].t1);
      expect(m.closest!.t).toBe(c[0].tMin);
      expect(m.closest!.d).toBeCloseTo(c[0].minD, 5);
      expect(m.closest!.dAlt).toBeCloseTo(c[0].dAlt, 3);
    }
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
  it("an empty callsign changes nothing", () => {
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
});
