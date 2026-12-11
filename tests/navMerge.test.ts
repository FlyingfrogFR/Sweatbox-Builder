// navMerge — combining the navdata of several sector / ESE files (7.15.0).
// Made-up data throughout; the files are built as text and read by the real
// parsers, so the shapes are the ones the deck stores. A real-data pass sits
// at the end and is skipped unless SBX_SECTORS points at a Sectors folder
// outside this repository (see tests/sim-real.test.ts).
import { describe, it, expect } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseSectorFile } from "../src/parsers/sct";
import { parseESE } from "../src/parsers/ese";
import { insideFir } from "../src/core/geo";
import {
  combineSct,
  combineEse,
  mergeSct,
  mergeEse,
  mergeFir,
  mergeFirBounds,
  emptySct,
  emptyEse,
  fileList,
  namedFirst,
  oldEse,
  starsThrough,
  storedChars,
  sctTakeOrder,
  eseTakeOrder,
  sctChanged,
  eseChanged,
  EARLIER,
  ESE_GEN,
  LOADED_SHARE,
  SAME_PLACE_NM,
  type EseData,
  type SctData,
} from "../src/state/navMerge";

// ---------- builders ----------
const dms = (v: number, pos: string, neg: string, w: number) => {
  const a = Math.abs(v);
  const d = Math.floor(a + 1e-9);
  const m = Math.floor((a - d) * 60 + 1e-7);
  const s = (a - d - m / 60) * 3600;
  const si = Math.floor(s + 1e-6);
  const ms = Math.round((s - si) * 1000);
  return `${v < 0 ? neg : pos}${String(d).padStart(w, "0")}.${String(m).padStart(2, "0")}.${String(si).padStart(2, "0")}.${String(ms).padStart(3, "0")}`;
};
const pos = (lat: number, lon: number) => `${dms(lat, "N", "S", 3)} ${dms(lon, "E", "W", 3)}`;
type Pt = [string, number, number];
const sctText = (o: {
  fixes?: Pt[];
  vor?: Pt[];
  ndb?: Pt[];
  airports?: Pt[];
  runways?: string[];
}) =>
  [
    "[VOR]",
    ...(o.vor || []).map(([n, la, lo]) => `${n} 115.000 ${pos(la, lo)}`),
    "[NDB]",
    ...(o.ndb || []).map(([n, la, lo]) => `${n} 350.000 ${pos(la, lo)}`),
    "[AIRPORT]",
    ...(o.airports || []).map(([n, la, lo]) => `${n} 118.000 ${pos(la, lo)} C`),
    "[RUNWAY]",
    ...(o.runways || []),
    "[FIXES]",
    ...(o.fixes || []).map(([n, la, lo]) => `${n} ${pos(la, lo)}`),
  ].join("\n");
const rwy = (apt: string, a: string, b: string, lat = 48, lon = 2) =>
  `${a} ${b} 090 270 ${pos(lat, lon)} ${pos(lat, lon + 0.05)} ${apt}`;

/** A rectangle sector of `fir`, lines named `${id}1..4`, corners as given. */
const sector = (
  fir: string,
  id: string,
  [s, w, n, e]: number[],
  band: [number, number] = [0, 19500],
  name = id,
) => {
  const c = (la: number, lo: number) => `COORD:${dms(la, "N", "S", 3)}:${dms(lo, "E", "W", 3)}`;
  return [
    `SECTORLINE:${id}1`,
    c(s, w),
    c(n, w),
    `SECTORLINE:${id}2`,
    c(n, w),
    c(n, e),
    `SECTORLINE:${id}3`,
    c(n, e),
    c(s, e),
    `SECTORLINE:${id}4`,
    c(s, e),
    c(s, w),
    `SECTOR:${fir}·${name}·000·195:${String(band[0]).padStart(5, "0")}:${String(band[1]).padStart(5, "0")}`,
    `OWNER:XX`,
    `BORDER:${id}1:${id}2:${id}3:${id}4`,
  ].join("\n");
};
const eseText = (o: {
  positions?: string[];
  stars?: string[];
  airspace?: string[];
  gates?: string[];
}) =>
  [
    "[POSITIONS]",
    ...(o.positions || []),
    "[SIDSSTARS]",
    ...(o.stars || []),
    "[AIRSPACE]",
    ...(o.airspace || []),
    "[FREETEXT]",
    ...(o.gates || []),
  ].join("\n");
const position = (cs: string, freq: string) =>
  `${cs}:${cs} name:${freq}:XX:X:LFXX:CTR:-:-:0000:0000`;
const star = (apt: string, r: string, name: string, pts: string) =>
  `STAR:${apt}:${r}:${name}:${pts}`;
const copx = (fix: string, from: string, to: string, lvl: string) =>
  `COPX:*:*:${fix}:*:*:${from}:${to}:*:${lvl}:${fix}`;
const gate = (apt: string, label: string, lat: number, lon: number) =>
  `${dms(lat, "N", "S", 3)}:${dms(lon, "E", "W", 3)}:${apt} Gates:${label}`;

const frozen = <T>(x: T): T => {
  if (x && typeof x === "object" && !Object.isFrozen(x)) {
    Object.freeze(x);
    for (const v of Object.values(x as any)) frozen(v);
  }
  return x;
};
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));
const firstOf = (l: any[]) => {
  const m = new Map<string, any>();
  for (const w of l) if (!m.has(w.name)) m.set(w.name, w);
  return m;
};
const lastOf = (l: any[]) => new Map<string, any>(l.map((w) => [w.name, w]));

// ---------- two made-up packages ----------
const A_SCT = () =>
  parseSectorFile(
    sctText({
      vor: [
        ["ABC", 48, 2],
        ["TWICE", 47, 1],
      ],
      ndb: [["NB", 48.5, 2.5]],
      airports: [
        ["LFAA", 48.1, 2.1],
        ["LFAB", 48.6, 2.6],
      ],
      runways: [rwy("LFAA", "09", "27"), rwy("LFAA", "09", "27"), rwy("LFAB", "04", "22")],
      fixes: [
        ["ALPHA", 48.2, 2.2],
        ["BRAVO", 48.3, 2.3],
        ["20LOC", 48.11, 2.11],
        ["TWICE", 47, 1],
        ["SHARE", 49, 3],
      ],
    }),
  );
const B_SCT = () =>
  parseSectorFile(
    sctText({
      vor: [["NEWV", 44, 0]],
      ndb: [["ABC", 44.5, 0.5]], // the name of A's VOR, as an NDB somewhere else
      airports: [
        ["LFAB", 48.6, 2.6],
        ["LFBA", 44.1, 0.1],
        ["LFAA", 44.9, 0.9], // moved
      ],
      runways: [rwy("LFAA", "09", "27"), rwy("LFBA", "14", "32"), rwy("LFBA", "14", "32")],
      fixes: [
        ["SHARE", 49, 3.0001], // the same fix, rounded differently
        ["20LOC", 44.11, 0.11], // a procedure point of another airport
        ["CHARL", 44.2, 0.2],
        ["NEWV", 44, 0], // B's own VOR + fix pair
        ["BRAVO", 48.3, 2.3],
      ],
    }),
  );
const A_ESE = () =>
  parseESE(
    eseText({
      positions: [position("LFAA_TWR", "118.100"), position("LFFF_CTR", "128.100")],
      stars: [
        star("LFAA", "09", "ALPHA1A", "ALPHA BRAVO 20LOC"),
        star("LFAA", "27", "ALPHA1B", "ALPHA BRAVO"),
      ],
      airspace: [
        sector("LFFF", "A", [48, 2, 49, 3]),
        sector("LFEE", "E", [48, 4, 49, 5]),
        copx("ALPHA", "LFFF·A·000·195", "LFEE·E·000·195", "FL150"),
        copx("ALPHA", "LFFF·A·000·195", "LFEE·E·000·195", "FL150"), // twice in the file
      ],
      gates: [gate("LFAA", "A1", 48.1, 2.1), gate("LFAA", "A2", 48.1, 2.101)],
    }),
  ) as EseData;
const B_ESE = () =>
  parseESE(
    eseText({
      positions: [position("LFFF_CTR", "128.100"), position("LFBA_TWR", "119.500")],
      stars: [
        star("LFAA", "09", "ALPHA1A", "ALPHA BRAVO 20LOC"), // identical
        star("LFAA", "27", "ALPHA1B", "ALPHA CHARL"), // same name, other points
        star("LFBA", "14", "CHARL1C", "CHARL NEWV"),
      ],
      airspace: [
        sector("LFFF", "A", [48, 2, 49, 3]), // A's sector again, same lines
        sector("LFFF", "B", [48.5, 2.5, 49.5, 3.5]), // overlapping it
        sector("LFBB", "X", [44, 0, 45, 1]),
        copx("ALPHA", "LFFF·A·000·195", "LFEE·E·000·195", "FL150"),
        copx("CHARL", "LFBB·X·000·195", "LFFF·B·000·195", "FL170"),
      ],
      gates: [gate("LFAA", "A1", 48.1, 2.1), gate("LFBA", "B1", 44.1, 0.1)],
    }),
  ) as EseData;

describe("one file through the merge is the parser's result", () => {
  it("sector file", () => {
    const a = A_SCT();
    const r = combineSct(emptySct(), [a]);
    expect(r.data).toEqual(a);
    expect(JSON.stringify(r.data)).toBe(JSON.stringify(a));
    expect(r.stats.waypoints).toEqual({ before: 0, added: 8, already: 0, total: 8 });
    expect(r.stats.elsewhere).toEqual([]);
    // the parser keeps a runway written twice; so does a first load
    expect(r.data.runways.length).toBe(3);
  });
  it("ESE", () => {
    const a = A_ESE();
    const r = combineEse(emptyEse(), [a]);
    expect(JSON.stringify(r.data)).toBe(JSON.stringify(a));
    expect(r.data.copx.length).toBe(2); // the COPX written twice stays twice
    expect(r.stats.firs).toEqual({ before: 0, total: 2, added: ["LFFF", "LFEE"], joined: [] });
  });
});

describe("mergeSct — what is loaded stays", () => {
  const a = frozen(A_SCT());
  const b = frozen(B_SCT());
  const { data, stats } = mergeSct(a, b);

  it("keeps every loaded entry, in place, and appends the new ones in file order", () => {
    expect(data.waypoints.slice(0, a.waypoints.length)).toEqual(a.waypoints);
    expect(data.waypoints.slice(a.waypoints.length).map((w) => `${w.type}:${w.name}`)).toEqual([
      "VOR:NEWV",
      "FIXES:CHARL",
      "FIXES:NEWV",
    ]);
    expect(data.airports.map((x) => x.name)).toEqual(["LFAA", "LFAB", "LFBA"]);
    expect(data.airports[0]).toEqual(a.airports[0]); // LFAA stays where it was
  });
  it("goes by NAME: a loaded name takes no second entry, whatever its type", () => {
    // B's NDB "ABC" is A's VOR name; B's "20LOC" belongs to another airport
    expect(data.waypoints.filter((w) => w.name === "ABC")).toEqual([a.waypoints[0]]);
    expect(data.waypoints.filter((w) => w.name === "20LOC").length).toBe(1);
    // a name the loaded data does not have comes with all its entries (VOR + fix)
    expect(data.waypoints.filter((w) => w.name === "NEWV").map((w) => w.type)).toEqual([
      "VOR",
      "FIXES",
    ]);
  });
  it("resolves every loaded name as before, first entry or last", () => {
    const f0 = firstOf(a.waypoints),
      f1 = firstOf(data.waypoints),
      l0 = lastOf(a.waypoints),
      l1 = lastOf(data.waypoints);
    for (const [n, w] of f0) expect(f1.get(n)).toBe(w);
    for (const [n, w] of l0) expect(l1.get(n)).toBe(w);
    // TWICE is a VOR and a fix in A: both readers keep their own answer
    expect(f1.get("TWICE").type).toBe("VOR");
    expect(l1.get("TWICE").type).toBe("FIXES");
  });
  it("counts what was added and what was there", () => {
    expect(stats.waypoints).toEqual({ before: 8, added: 3, already: 4, total: 11 });
    expect(stats.airports).toEqual({ before: 2, added: 1, already: 2, total: 3 });
    expect(stats.runways).toEqual({ before: 3, added: 2, already: 1, total: 5 });
  });
  it("names the fixes and airports the new file places somewhere else — not the ones a rounding apart", () => {
    expect(stats.elsewhere).toEqual(["ABC", "20LOC"]);
    expect(stats.airportsElsewhere).toEqual(["LFAA"]);
    // one file onto loaded data: nothing is "between new files"
    expect(stats.between).toEqual([]);
    expect(stats.airportsBetween).toEqual([]);
    // B's LFAA 09/27 is A's, line for line
    expect(stats.runwaysChanged).toEqual([]);
  });
  it("runways: a loaded one is not added again, two of a new one stay two", () => {
    expect(data.runways.filter((r) => r.airport === "LFAA").length).toBe(2); // A's own pair
    expect(data.runways.filter((r) => r.airport === "LFBA").length).toBe(2); // as B wrote it
  });
  it("the same place, in miles: a second of arc is, a quarter of a mile is not", () => {
    const base = {
      waypoints: [{ name: "PT", lat: 48, lon: 2, type: "FIXES" }],
      airports: [],
      runways: [],
    };
    const at = (dLat: number, dLon: number) =>
      mergeSct(base, {
        waypoints: [{ name: "PT", lat: 48 + dLat, lon: 2 + dLon, type: "FIXES" }],
        airports: [],
        runways: [],
      }).stats.elsewhere;
    const sec = 1 / 3600;
    for (const [a, b] of [
      [sec, 0],
      [-sec, 0],
      [0, sec],
      [0, -sec],
      [sec, sec],
    ])
      expect([a, b, at(a, b)]).toEqual([a, b, []]);
    expect(at(0.25 / 60, 0)).toEqual(["PT"]);
    // east-west miles are shorter in degrees up here: 0.04 NM due east is the same place…
    const east = (nm: number) => nm / (60 * Math.cos((48 * Math.PI) / 180));
    expect(at(0, east(0.04))).toEqual([]);
    expect(at(0, -east(0.04))).toEqual([]);
    // …and 0.07 NM is not
    expect(at(0, east(0.07))).toEqual(["PT"]);
  });
  it("names and runway ends are the same name whatever their case", () => {
    // (the parser upper-cases names; navdata stored long ago, or a bundle, may not have)
    const loaded: SctData = {
      waypoints: [{ name: "alpha", lat: 48, lon: 2, type: "FIXES" }],
      airports: [{ name: "lfaa", lat: 48, lon: 2, type: "AIRPORT" }],
      runways: [{ airport: "lfaa", ident1: "09l", ident2: "27r" }],
    };
    const file: SctData = {
      waypoints: [{ name: "ALPHA", lat: 40, lon: 2, type: "FIXES" }],
      airports: [{ name: "LFAA", lat: 40, lon: 2, type: "AIRPORT" }],
      runways: [{ airport: "LFAA", ident1: "09L", ident2: "27R" }],
    };
    const r = combineSct(loaded, [file]);
    expect(r.data).toEqual(loaded);
    expect(r.stats.elsewhere).toEqual(["ALPHA"]);
    expect(r.stats.airportsElsewhere).toEqual(["LFAA"]);
    expect(r.stats.runways).toEqual({ before: 1, added: 0, already: 1, total: 1 });
  });
  it("a loaded name at two places: a new fix is elsewhere only when it is at neither", () => {
    const base = {
      waypoints: [
        { name: "CF27", lat: 48, lon: 2, type: "VOR" },
        { name: "CF27", lat: 44, lon: 0, type: "FIXES" },
      ],
      airports: [],
      runways: [],
    };
    const at = (lat: number, lon: number) =>
      mergeSct(base, {
        waypoints: [{ name: "CF27", lat, lon, type: "FIXES" }],
        airports: [],
        runways: [],
      }).stats.elsewhere;
    expect(at(48, 2)).toEqual([]);
    expect(at(44, 0)).toEqual([]);
    expect(at(46, 1)).toEqual(["CF27"]);
  });
  it("the same-place limit", () => {
    const base = {
      waypoints: [{ name: "PT", lat: 48, lon: 2, type: "FIXES" }],
      airports: [],
      runways: [],
    };
    const at = (nm: number) =>
      mergeSct(base, {
        waypoints: [{ name: "PT", lat: 48 + nm / 60, lon: 2, type: "FIXES" }],
        airports: [],
        runways: [],
      }).stats.elsewhere;
    expect(at(SAME_PLACE_NM * 0.9)).toEqual([]);
    expect(at(SAME_PLACE_NM * 1.1)).toEqual(["PT"]);
    // a fix without a readable place is not "the same place"
    expect(
      mergeSct(base, {
        waypoints: [{ name: "PT", lat: NaN, lon: 2, type: "FIXES" }],
        airports: [],
        runways: [],
      }).stats.elsewhere,
    ).toEqual(["PT"]);
  });
  it("a name is told once, and lower case is the same name", () => {
    const base = {
      waypoints: [{ name: "PT", lat: 48, lon: 2, type: "VOR" }],
      airports: [],
      runways: [],
    };
    const r = mergeSct(base, {
      waypoints: [
        { name: "pt", lat: 40, lon: 2, type: "VOR" },
        { name: "PT", lat: 41, lon: 2, type: "FIXES" },
      ],
      airports: [],
      runways: [],
    });
    expect(r.data.waypoints.length).toBe(1);
    expect(r.stats.waypoints.already).toBe(2);
    expect(r.stats.elsewhere).toEqual(["PT"]);
  });
  it("leaves its inputs alone (they were frozen)", () => {
    expect(a).toEqual(A_SCT());
    expect(b).toEqual(B_SCT());
  });
});

describe("mergeEse", () => {
  const a = frozen(A_ESE());
  const b = frozen(B_ESE());
  const { data, stats } = mergeEse(a, b);

  it("positions by callsign and frequency, the parser's own key", () => {
    expect(data.positions.map((p) => p.callsign)).toEqual(["LFAA_TWR", "LFFF_CTR", "LFBA_TWR"]);
    expect(stats.positions).toEqual({ before: 2, added: 1, already: 1, total: 3 });
  });
  it("STARs: the identical line once, the same name with other points kept beside it", () => {
    expect(
      data.stars.map((s) => `${s.airport}/${s.runway}/${s.name}/${s.waypoints.join(" ")}`),
    ).toEqual([
      "LFAA/09/ALPHA1A/ALPHA BRAVO 20LOC",
      "LFAA/27/ALPHA1B/ALPHA BRAVO",
      "LFAA/27/ALPHA1B/ALPHA CHARL",
      "LFBA/14/CHARL1C/CHARL NEWV",
    ]);
    expect(stats.stars).toEqual({ before: 2, added: 2, already: 1, total: 4 });
  });
  it("COPX: a loaded line is not added again; the file's own double stays", () => {
    expect(data.copx.map((c) => c.fix)).toEqual(["ALPHA", "ALPHA", "CHARL"]);
    expect(stats.copx).toEqual({ before: 2, added: 1, already: 1, total: 3 });
  });
  it("gates by airport, label and place", () => {
    expect(data.gates.map((g) => `${g.icao}:${g.label}`)).toEqual([
      "LFAA:A1",
      "LFAA:A2",
      "LFBA:B1",
    ]);
    expect(stats.gates).toEqual({ before: 2, added: 1, already: 1, total: 3 });
  });
  it("FIR outlines: new FIRs as the parser gave them, shared ones joined", () => {
    expect(Object.keys(data.firBounds)).toEqual(["LFFF", "LFEE", "LFBB"]);
    expect(stats.firs).toEqual({ before: 2, total: 3, added: ["LFBB"], joined: ["LFFF"] });
    expect(data.firBounds.LFBB).toEqual(b.firBounds.LFBB);
    expect(data.firBounds.LFEE).toBe(a.firBounds.LFEE); // untouched: the same array
  });
  it("leaves its inputs alone (they were frozen)", () => {
    expect(a).toEqual(A_ESE());
    expect(b).toEqual(B_ESE());
  });
});

describe("mergeFir — two files' outlines of one FIR", () => {
  const a = A_ESE().firBounds.LFFF; // one square, sector 0
  const b = B_ESE().firBounds.LFFF; // the same square (0) and an overlapping one (1)
  const m = mergeFir(a, b);
  const ords = (segs: number[][]) => [...new Set(segs.flatMap((s) => s.slice(6)))].sort();

  it("the sector traced by the loaded lines is that sector again: nothing is doubled", () => {
    expect(m.grew).toBe(true);
    expect(m.segs.slice(0, a.length)).toEqual(a); // loaded lines untouched
    expect(m.segs.length).toBe(a.length + 4); // only B's second square is new
    expect(ords(a)).toEqual([0]);
    expect(ords(m.segs)).toEqual([0, 1]); // renumbered after the loaded sector
  });
  it("a point is inside when either file puts it inside", () => {
    let n = 0;
    for (let lat = 47.55; lat < 50; lat += 0.1)
      for (let lon = 1.55; lon < 4; lon += 0.1) {
        const p = { lat, lon };
        expect(insideFir(p, m.segs)).toBe(insideFir(p, a) || insideFir(p, b));
        n++;
      }
    expect(n).toBeGreaterThan(500);
    expect(insideFir({ lat: 49.25, lon: 3.25 }, m.segs)).toBe(true); // only in B's second square
    expect(insideFir({ lat: 49.25, lon: 3.25 }, a)).toBe(false);
  });
  it("merging what is loaded changes nothing", () => {
    expect(mergeFir(a, a)).toEqual({ segs: a, grew: false });
    expect(mergeFir(m.segs, b)).toEqual({ segs: m.segs, grew: false });
    expect(mergeFir(m.segs, a)).toEqual({ segs: m.segs, grew: false });
  });
  it("a shared line of two different sectors is stored once and bounds both", () => {
    // loaded: square W (sector 0). new: square E sharing W's east side, as sector 0 of ITS file.
    const W = [
      [48, 2, 49, 2, 0, 19500, 0],
      [49, 2, 49, 3, 0, 19500, 0],
      [49, 3, 48, 3, 0, 19500, 0],
      [48, 3, 48, 2, 0, 19500, 0],
    ];
    const E = [
      [49, 3, 48, 3, 0, 19500, 0], // the shared side, same ends and band
      [49, 3, 49, 4, 0, 19500, 0],
      [49, 4, 48, 4, 0, 19500, 0],
      [48, 4, 48, 3, 0, 19500, 0],
    ];
    const r = mergeFir(W, E);
    expect(r.segs.length).toBe(7);
    expect(r.segs[2]).toEqual([49, 3, 48, 3, 0, 19500, 0, 1]);
    expect(W[2]).toEqual([49, 3, 48, 3, 0, 19500, 0]); // the loaded array was copied, not written
    for (const [lat, lon, want] of [
      [48.5, 2.5, true],
      [48.5, 3.5, true],
      [48.5, 4.5, false],
      [48.5, 1.5, false],
      [49.5, 3, false],
    ] as [number, number, boolean][])
      expect(insideFir({ lat, lon }, r.segs)).toBe(want);
  });
  it("the same ends at a level band that is apart is another line", () => {
    const lo = [[48, 2, 49, 2, 0, 5000, 0]];
    const hi = [[48, 2, 49, 2, 19500, 66000, 0]];
    expect(mergeFir(lo, hi).segs).toEqual([
      [48, 2, 49, 2, 0, 5000, 0],
      [48, 2, 49, 2, 19500, 66000, 1],
    ]);
    // nothing between FL050 and FL195 was invented
    expect(linesAt(mergeFir(lo, hi).segs, 12000)).toEqual([]);
  });
  it("…and at a band that touches or overlaps, the loaded line widened to both", () => {
    const lo = [[48, 2, 49, 2, 0, 19500, 0]];
    expect(mergeFir(lo, [[49, 2, 48, 2, 19500, 66000, 0]])).toEqual({
      segs: [[48, 2, 49, 2, 0, 66000, 0]],
      grew: true,
    });
    expect(mergeFir(lo, [[48, 2, 49, 2, 5000, 24500, 7]]).segs).toEqual([
      [48, 2, 49, 2, 0, 24500, 0],
    ]);
    expect(lo).toEqual([[48, 2, 49, 2, 0, 19500, 0]]); // the loaded array was copied, not written
  });
  it("a new line of an open sector (no sector number) is added once, as a line to cross", () => {
    const base = [[48, 2, 49, 2, 0, 19500, 0]];
    const add = [
      [48, 2, 49, 2, 0, 19500], // loaded already
      [50, 2, 51, 2, 0, 19500], // new
    ];
    const r = mergeFir(base, add);
    expect(r.segs).toEqual([
      [48, 2, 49, 2, 0, 19500, 0],
      [50, 2, 51, 2, 0, 19500],
    ]);
    expect(mergeFir(r.segs, add).grew).toBe(false);
  });
  it("a loaded line without sectors takes the new file's", () => {
    const r = mergeFir([[48, 2, 49, 2, 0, 19500]], [[48, 2, 49, 2, 0, 19500, 0]]);
    expect(r.segs).toEqual([[48, 2, 49, 2, 0, 19500, 0]]);
  });
  it("two identical lines inside the new file stay two (as parsed), and count twice", () => {
    const add = [
      [48, 2, 49, 2, 0, 19500, 0],
      [48, 2, 49, 2, 0, 19500, 0],
    ];
    const r = mergeFir([[40, 0, 41, 0, 0, 19500, 0]], add);
    expect(r.segs).toEqual([
      [40, 0, 41, 0, 0, 19500, 0],
      [48, 2, 49, 2, 0, 19500, 1],
      [48, 2, 49, 2, 0, 19500, 1],
    ]);
    // …and onto a loaded copy of that line they still count twice for their sector
    const on = mergeFir([[48, 2, 49, 2, 0, 19500, 0]], [...add, [50, 2, 51, 2, 0, 19500, 0]]);
    expect(on.segs[0]).toEqual([48, 2, 49, 2, 0, 19500, 0, 1, 1]);
  });
  it("lines saved before level bands existed are kept and not doubled", () => {
    const old = [[48, 2, 49, 2]];
    const r = mergeFir(old, [
      [48, 2, 49, 2],
      [50, 2, 51, 2],
    ]);
    expect(r.segs).toEqual([
      [48, 2, 49, 2],
      [50, 2, 51, 2],
    ]);
  });
  it("a new sector traced only by loaded lines still joins the FIR", () => {
    // loaded: two squares side by side (sectors 0 and 1). new: the rectangle around both.
    const W = [
      [48, 2, 49, 2, 0, 19500, 0],
      [49, 2, 49, 3, 0, 19500, 0],
      [49, 3, 48, 3, 0, 19500, 0, 1],
      [48, 3, 48, 2, 0, 19500, 0],
      [49, 3, 49, 4, 0, 19500, 1],
      [49, 4, 48, 4, 0, 19500, 1],
      [48, 4, 48, 3, 0, 19500, 1],
    ];
    const around = [0, 1, 3, 4, 5, 6].map((i) => [...W[i].slice(0, 6), 0]);
    const r = mergeFir(W, around);
    expect(r.grew).toBe(true);
    expect(r.segs.length).toBe(W.length); // no new line
    expect(r.segs[0]).toEqual([48, 2, 49, 2, 0, 19500, 0, 2]); // a new number, after the loaded ones
    expect(r.segs[2]).toEqual(W[2]); // the inner line is not part of it
    const j = mergeFirBounds({ LFFF: W }, { LFFF: around });
    expect(j.joined).toEqual(["LFFF"]);
    expect(j.bounds.LFFF).toEqual(r.segs);
  });
  it("mergeFirBounds: an empty outline neither adds nor erases a FIR", () => {
    const base = { LFFF: a };
    const r = mergeFirBounds(base, { LFFF: [], LFXX: [] });
    expect(r).toEqual({ bounds: { LFFF: a }, added: [], joined: [] });
    expect(mergeFirBounds({ LFXX: [] }, { LFXX: b }).added).toEqual(["LFXX"]);
  });
});

// A rectangle as four lines, and the same lines traced the other way round.
const sq = (s: number, w: number, n: number, e: number, lo: number, hi: number, ...o: number[]) => [
  [s, w, n, w, lo, hi, ...o],
  [n, w, n, e, lo, hi, ...o],
  [n, e, s, e, lo, hi, ...o],
  [s, e, s, w, lo, hi, ...o],
];
const backwards = (segs: number[][]) =>
  segs.map(([a, b, c, d, ...rest]) => [c, d, a, b, ...rest]).reverse();
/** The generator's direction reference: the mean of every line's ends. */
const reference = (segs: number[][]) => {
  let lat = 0,
    lon = 0;
  for (const sg of segs) {
    lat += sg[0] + sg[2];
    lon += sg[1] + sg[3];
  }
  return [lat / (segs.length * 2), lon / (segs.length * 2)];
};
/** The lines there are to cross at a level, whichever way they were traced. */
const linesAt = (segs: number[][], ft: number) => {
  const out = new Set<string>();
  for (const sg of segs) {
    if (sg.length >= 6 && !(sg[4] <= ft && ft <= sg[5])) continue;
    const a = `${sg[0]},${sg[1]}`,
      b = `${sg[2]},${sg[3]}`;
    out.add(a < b ? `${a};${b}` : `${b};${a}`);
  }
  return [...out].sort();
};

describe("mergeFir — what the loaded outline already has is not stored again", () => {
  const base = sq(48, 2, 49, 3, 0, 66000, 0);

  it("the same sector traced the other way is that sector again", () => {
    expect(mergeFir(base, backwards(sq(48, 2, 49, 3, 0, 66000, 5)))).toEqual({
      segs: base,
      grew: false,
    });
  });
  it("…and under a narrower level band, as a neighbour's file gives it", () => {
    expect(mergeFir(base, sq(48, 2, 49, 3, 0, 19500, 0))).toEqual({ segs: base, grew: false });
    expect(mergeFir(base, backwards(sq(48, 2, 49, 3, 19500, 24500, 3)))).toEqual({
      segs: base,
      grew: false,
    });
    // so the direction reference of the loaded FIR stays where it was
    expect(reference(mergeFir(base, sq(48, 2, 49, 3, 0, 19500, 0)).segs)).toEqual(reference(base));
  });
  it("a band that reaches further widens the loaded lines: the boundary exists at more levels", () => {
    const low = sq(48, 2, 49, 3, 0, 19500, 0);
    const r = mergeFir(low, backwards(sq(48, 2, 49, 3, 0, 66000, 4)));
    // the same four lines, the same sector, no second copy — only the band grew
    expect(r).toEqual({ segs: sq(48, 2, 49, 3, 0, 66000, 0), grew: true });
    expect(linesAt(low, 30000)).toEqual([]);
    expect(linesAt(r.segs, 30000).length).toBe(4);
    expect(reference(r.segs)).toEqual(reference(low));
    // a floor reaching lower counts too
    expect(mergeFir(sq(48, 2, 49, 3, 5000, 66000, 0), sq(48, 2, 49, 3, 0, 66000, 0))).toEqual({
      segs: sq(48, 2, 49, 3, 0, 66000, 0),
      grew: true,
    });
    // either order gives the same lines
    expect(mergeFir(sq(48, 2, 49, 3, 0, 66000, 0), low)).toEqual({
      segs: sq(48, 2, 49, 3, 0, 66000, 0),
      grew: false,
    });
  });
  it("a new sector on a loaded line traced the other way: the loaded line takes its number", () => {
    const E = [
      [48, 3, 49, 3, 0, 19500, 0], // the loaded east side, south to north here, lower band
      [49, 3, 49, 4, 0, 19500, 0],
      [49, 4, 48, 4, 0, 19500, 0],
      [48, 4, 48, 3, 0, 19500, 0],
    ];
    const r = mergeFir(base, E);
    expect(r.segs.length).toBe(7);
    expect(r.segs[2]).toEqual([49, 3, 48, 3, 0, 66000, 0, 1]);
    expect(r.segs.slice(4)).toEqual(E.slice(1).map((sg) => [...sg.slice(0, 6), 1]));
    for (const [lat, lon, want] of [
      [48.5, 2.5, true],
      [48.5, 3.5, true],
      [48.5, 4.5, false],
      [49.5, 3, false],
    ] as [number, number, boolean][])
      expect(insideFir({ lat, lon }, r.segs)).toBe(want);
    expect(mergeFir(r.segs, E).grew).toBe(false);
    expect(mergeFir(r.segs, backwards(E)).grew).toBe(false);
  });
  it("a loaded sector again, some of its lines apart in level: those lines are stored, under a new number", () => {
    const low = sq(48, 2, 49, 3, 0, 5000, 0);
    const add = [
      ...sq(48, 2, 49, 3, 0, 5000, 0).slice(0, 2),
      ...sq(48, 2, 49, 3, 19500, 66000, 0).slice(2),
    ];
    const r = mergeFir(low, add);
    expect(r.segs).toEqual([
      [48, 2, 49, 2, 0, 5000, 0, 1],
      [49, 2, 49, 3, 0, 5000, 0, 1],
      [49, 3, 48, 3, 0, 5000, 0],
      [48, 3, 48, 2, 0, 5000, 0],
      [49, 3, 48, 3, 19500, 66000, 1],
      [48, 3, 48, 2, 19500, 66000, 1],
    ]);
    expect(insideFir({ lat: 48.5, lon: 2.5 }, r.segs)).toBe(true);
    expect(insideFir({ lat: 48.5, lon: 3.5 }, r.segs)).toBe(false);
    expect(mergeFir(r.segs, add).grew).toBe(false);
  });
  it("a line of an open sector: covered, it changes nothing; reaching further, it widens the loaded line", () => {
    expect(mergeFir(base, [[49, 2, 48, 2, 0, 19500]])).toEqual({ segs: base, grew: false });
    const r = mergeFir(base, [[48, 2, 49, 2, 0, 99000]]);
    expect(r.segs).toEqual([[48, 2, 49, 2, 0, 99000, 0], ...base.slice(1)]);
    // a new line of an open sector is a line to cross, with no sector number
    expect(mergeFir(base, [[50, 2, 51, 2, 0, 19500]]).segs).toEqual([
      ...base,
      [50, 2, 51, 2, 0, 19500],
    ]);
  });
  it("a second line is not widened when one of the loaded lines already has the band", () => {
    const two = [
      [48, 2, 49, 2, 0, 19500, 0],
      [48, 2, 49, 2, 19500, 66000, 1],
    ];
    // touches the first line's band, lies within the second's: nothing to do
    expect(mergeFir(two, [[48, 2, 49, 2, 19500, 30000]])).toEqual({ segs: two, grew: false });
  });

  it("lines without a level band (navdata saved long ago) are matched whole", () => {
    const old = [[48, 2, 49, 2]];
    expect(mergeFir(old, [[48, 2, 49, 2]])).toEqual({ segs: old, grew: false });
    expect(mergeFir(old, [[49, 2, 49, 3]])).toEqual({ segs: [...old, [49, 2, 49, 3]], grew: true });
  });
  it("a line widened by one new line is the loaded line for the next one", () => {
    const base = [[48, 2, 49, 2, 0, 10000, 0]];
    const r = mergeFir(base, [
      [48, 2, 49, 2, 10000, 20000],
      [49, 2, 48, 2, 20000, 30000], // meets the band only once the first has widened it
    ]);
    expect(r).toEqual({ segs: [[48, 2, 49, 2, 0, 30000, 0]], grew: true });
  });
  it("a new sector with a loaded sector's sides and one of them twice is another sector", () => {
    const base = sq(48, 2, 49, 3, 0, 66000, 0);
    const add = [...sq(48, 2, 49, 3, 0, 66000, 0), [48, 2, 49, 2, 0, 66000, 0]];
    const m = mergeFir(base, add);
    expect(m.segs.length).toBe(4); // no line is stored twice
    let onlyNew = 0;
    for (let lat = 46.75; lat < 51; lat += 0.5)
      for (let lon = -0.25; lon < 6; lon += 0.5) {
        const p = { lat, lon };
        const [a, b] = [insideFir(p, base), insideFir(p, add)];
        if (b && !a) onlyNew++;
        expect([lat, lon, insideFir(p, m.segs)]).toEqual([lat, lon, a || b]);
      }
    // the doubled side does change where "inside" is: the merge must not drop that sector
    expect(onlyNew).toBeGreaterThan(0);
  });

  // Made-up line soups: whatever the files hold, the three readers get from the
  // merged outline what they get from the two files side by side.
  it("holds for any pair of outlines (seeded)", () => {
    let seed = 20261211;
    const rnd = (n: number) => {
      // mulberry32: whole-number maths that stays inside 32 bits
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) % n;
    };
    const bands = [
      [0, 19500],
      [0, 66000],
      [19500, 66000],
      [5000, 24500],
      [0, 5000],
    ];
    const pt = () => [47 + rnd(4), 1 + rnd(4)];
    const soup = (sectors: number) => {
      const segs: number[][] = [];
      const n = 3 + rnd(9);
      for (let i = 0; i < n; i++) {
        const [a, b] = [pt(), pt()];
        if (a[0] === b[0] && a[1] === b[1]) continue;
        const ords = [...new Set(Array.from({ length: rnd(3) }, () => rnd(sectors) * 2))];
        segs.push([...a, ...b, ...bands[rnd(bands.length)], ...ords]);
      }
      return segs;
    };
    const levels = [0, 2500, 5000, 12000, 19500, 22000, 24500, 40000, 66000];
    let runs = 0,
      dropped = 0;
    for (let t = 0; t < 400; t++) {
      const a = soup(3);
      // half the time the second file is the first one again in part, flipped or narrowed
      const b =
        t % 2
          ? soup(3)
          : [
              ...backwards(a).map((sg) =>
                rnd(2) ? sg : [...sg.slice(0, 4), 0, 5000, ...sg.slice(6)],
              ),
              ...soup(2),
            ];
      const m = mergeFir(a, b);
      // loaded lines stay where they were: same ends, their numbers first, a band that only widens
      a.forEach((sg, i) => {
        const now = m.segs[i];
        expect(now.slice(0, 4)).toEqual(sg.slice(0, 4));
        expect(now.slice(6, sg.length)).toEqual(sg.slice(6));
        expect(now[4] <= sg[4] && sg[5] <= now[5]).toBe(true);
      });
      // the other load order stores other lines at times, yet reads the same
      const w = mergeFir(b, a);
      for (let lat = 46.5; lat < 52; lat += 0.5)
        for (let lon = 0.5; lon < 6; lon += 0.5) {
          const p = { lat, lon };
          const either = insideFir(p, a) || insideFir(p, b);
          if (insideFir(p, m.segs) !== either || insideFir(p, w.segs) !== either)
            throw new Error(`inside differs at ${lat},${lon} in run ${t}`);
        }
      for (const ft of levels) {
        expect(linesAt(m.segs, ft)).toEqual(linesAt([...a, ...b], ft));
        expect(linesAt(w.segs, ft)).toEqual(linesAt(m.segs, ft));
      }
      expect(mergeFir(m.segs, b).grew).toBe(false);
      expect(mergeFir(m.segs, a).grew).toBe(false);
      expect(m.grew).toBe(JSON.stringify(m.segs) !== JSON.stringify(a));
      // no line is stored that a loaded line could have been: same ends, bands that meet
      for (const sg of m.segs.slice(a.length))
        expect(
          a.some(
            (o) =>
              linesAt([o], o[4])[0] === linesAt([sg], sg[4])[0] && o[4] <= sg[5] && sg[4] <= o[5],
          ),
        ).toBe(false);
      dropped += a.length + b.length - m.segs.length;
      runs++;
    }
    expect(runs).toBe(400);
    expect(dropped).toBeGreaterThan(500); // the cases above do meet lines that are loaded
  });
});

// A file whose first sector is open (one border has no traced line): its number
// is used up, so the closed sector after it is 1 and the numbers are sparse.
const SPARSE_ESE = () =>
  parseESE(
    eseText({
      airspace: [
        "SECTORLINE:O1",
        `COORD:${dms(50, "N", "S", 3)}:${dms(2, "E", "W", 3)}`,
        `COORD:${dms(51, "N", "S", 3)}:${dms(2, "E", "W", 3)}`,
        "SECTOR:LFFF·OPEN·000·195:00000:19500",
        "OWNER:XX",
        "BORDER:O1:CIRCLE9",
        sector("LFFF", "A", [48, 2, 49, 3]),
      ],
    }),
  ) as EseData;

describe("sector numbers need not start at 0 nor follow on", () => {
  it("one such file through the merge is the parser's result", () => {
    const x = SPARSE_ESE();
    expect(x.firBounds.LFFF.map((sg) => sg.slice(6))).toEqual([[], [1], [1], [1], [1]]);
    expect(JSON.stringify(combineEse(emptyEse(), [x]).data)).toBe(JSON.stringify(x));
    expect(combineEse(x, [SPARSE_ESE()]).data).toEqual(x);
  });
  it("new sectors are numbered after the HIGHEST loaded number, and loaded ones keep theirs", () => {
    const x = SPARSE_ESE().firBounds.LFFF;
    const m = mergeFir(x, B_ESE().firBounds.LFFF); // B: A's square again (0) and square B (1)
    expect(m.segs.slice(0, x.length)).toEqual(x);
    expect(m.segs.slice(x.length).map((sg) => sg.slice(6))).toEqual([[2], [2], [2], [2]]);
    expect(insideFir({ lat: 49.25, lon: 3.25 }, m.segs)).toBe(true);
  });
});

describe("keys: every part of a key counts", () => {
  it("runways: airport and both idents", () => {
    const r = mergeSct(
      parseSectorFile(sctText({ runways: [rwy("LFAA", "09", "27")] })),
      parseSectorFile(
        sctText({
          runways: [
            rwy("LFAA", "09", "27"),
            rwy("LFAB", "09", "27"), // the same idents at another airport
            rwy("LFAA", "09L", "27R"), // a second runway of the loaded airport
            rwy("LFAA", "09", "27R"),
            rwy("LFAA", "09L", "27"),
          ],
        }),
      ),
    );
    expect(r.data.runways.map((x) => `${x.airport} ${x.ident1}/${x.ident2}`)).toEqual([
      "LFAA 09/27",
      "LFAB 09/27",
      "LFAA 09L/27R",
      "LFAA 09/27R",
      "LFAA 09L/27",
    ]);
    expect(r.stats.runways).toEqual({ before: 1, added: 4, already: 1, total: 5 });
  });
  it("positions: callsign and frequency", () => {
    const base = parseESE(eseText({ positions: [position("LFFF_CTR", "128.100")] })) as EseData;
    const add = parseESE(
      eseText({
        positions: [
          position("LFFF_CTR", "128.100"),
          position("LFFF_CTR", "132.000"), // the callsign on another frequency
          position("LFEE_CTR", "128.100"), // another callsign on the frequency
        ],
      }),
    ) as EseData;
    const r = mergeEse(base, add);
    expect(r.data.positions.map((p) => `${p.callsign} ${p.freq}`)).toEqual([
      "LFFF_CTR 128.100",
      "LFFF_CTR 132.000",
      "LFEE_CTR 128.100",
    ]);
    expect(r.stats.positions).toEqual({ before: 1, added: 2, already: 1, total: 3 });
  });
  it("STARs: airport, runway, name, points", () => {
    const base = parseESE(
      eseText({ stars: [star("LFAA", "09", "ALPHA1A", "ALPHA BRAVO")] }),
    ) as EseData;
    const add = parseESE(
      eseText({
        stars: [
          star("LFAA", "09", "ALPHA1A", "ALPHA BRAVO"),
          star("LFAB", "09", "ALPHA1A", "ALPHA BRAVO"), // another airport
          star("LFAA", "27", "ALPHA1A", "ALPHA BRAVO"), // another runway
          star("LFAA", "09", "ALPHA2A", "ALPHA BRAVO"), // another name
          star("LFAA", "09", "ALPHA1A", "ALPHA CHARL"), // other points
        ],
      }),
    ) as EseData;
    const r = mergeEse(base, add);
    expect(r.data.stars.map((x) => `${x.airport}/${x.runway}/${x.name}/${x.waypoints[1]}`)).toEqual(
      [
        "LFAA/09/ALPHA1A/BRAVO",
        "LFAB/09/ALPHA1A/BRAVO",
        "LFAA/27/ALPHA1A/BRAVO",
        "LFAA/09/ALPHA2A/BRAVO",
        "LFAA/09/ALPHA1A/CHARL",
      ],
    );
    expect(r.stats.stars).toEqual({ before: 1, added: 4, already: 1, total: 5 });
  });
  it("COPX: the whole line — fix, level, sectors", () => {
    const one = copx("ALPHA", "LFFF·A·000·195", "LFEE·E·000·195", "FL150");
    const base = parseESE(eseText({ airspace: [one] })) as EseData;
    const add = parseESE(
      eseText({
        airspace: [
          one,
          copx("ALPHA", "LFFF·A·000·195", "LFEE·E·000·195", "FL170"), // another level
          copx("ALPHA", "LFFF·A·000·195", "LFBB·X·000·195", "FL150"), // another FIR pair
          copx("ALPHA", "LFFF·A·195·660", "LFEE·E·000·195", "FL150"), // another band
          copx("BRAVO", "LFFF·A·000·195", "LFEE·E·000·195", "FL150"), // another fix
        ],
      }),
    ) as EseData;
    const r = mergeEse(base, add);
    expect(r.stats.copx).toEqual({ before: 1, added: 4, already: 1, total: 5 });
    expect(r.data.copx.map((c) => `${c.fix} ${c.level} ${c.toFir} ${c.fromLower}`)).toEqual([
      "ALPHA 15000 LFEE 0",
      "ALPHA 17000 LFEE 0",
      "ALPHA 15000 LFBB 0",
      "ALPHA 15000 LFEE 19500",
      "BRAVO 15000 LFEE 0",
    ]);
  });
  it("gates: airport, label and place", () => {
    const base = parseESE(eseText({ gates: [gate("LFAA", "A1", 48.1, 2.1)] })) as EseData;
    const add = parseESE(
      eseText({
        gates: [
          gate("LFAA", "A1", 48.1, 2.1),
          gate("LFAA", "A1", 48.2, 2.1), // the label at another place
          gate("LFAA", "A2", 48.1, 2.1), // another label at the place
          gate("LFAB", "A1", 48.1, 2.1), // another airport
        ],
      }),
    ) as EseData;
    const r = mergeEse(base, add);
    expect(r.data.gates.map((g) => `${g.icao}:${g.label}:${g.lat.toFixed(1)}`)).toEqual([
      "LFAA:A1:48.1",
      "LFAA:A1:48.2",
      "LFAA:A2:48.1",
      "LFAB:A1:48.1",
    ]);
    expect(r.stats.gates).toEqual({ before: 1, added: 3, already: 1, total: 4 });
  });
});

describe("keys, one field at a time", () => {
  it("COPX: any one of its fourteen fields makes another COPX", () => {
    const [c] = (
      parseESE(
        eseText({
          airspace: [
            "FIR_COPX:LFAA:*:ALPHA:BRAVO:*:LFFF·A·000·195:LFEE·E·195·660:FL150:FL130:ALPHA",
          ],
        }),
      ) as EseData
    ).copx;
    const other: Record<string, any> = {
      fix: "ZULU",
      level: 1,
      destApt: "LFZZ",
      depApt: "LFZZ",
      nextFix: "ZULU",
      climbLevel: 1,
      descendLevel: 1,
      kind: "copx",
      fromFir: "LFZZ",
      toFir: "LFZZ",
      fromLower: 1,
      fromUpper: 1,
      toLower: 1,
      toUpper: 1,
    };
    // the parser's fields, all of them, each with a value the entry does not have
    expect(Object.keys(other).sort()).toEqual(Object.keys(c).sort());
    for (const f of Object.keys(other)) expect([f, c[f] === other[f]]).toEqual([f, false]);
    for (const f of Object.keys(other)) {
      const r = mergeEse(
        { ...emptyEse(), copx: [c] },
        { ...emptyEse(), copx: [{ ...c }, { ...c, [f]: other[f] }] },
      );
      expect([f, r.stats.copx]).toEqual([f, { before: 1, added: 1, already: 1, total: 2 }]);
    }
  });
  it("gates: a gate moved in longitude only is another gate", () => {
    const base = parseESE(eseText({ gates: [gate("LFAA", "A1", 48.1, 2.1)] })) as EseData;
    const add = parseESE(
      eseText({ gates: [gate("LFAA", "A1", 48.1, 2.1), gate("LFAA", "A1", 48.1, 2.2)] }),
    ) as EseData;
    const r = mergeEse(base, add);
    expect(r.stats.gates).toEqual({ before: 1, added: 1, already: 1, total: 2 });
    expect(r.data.gates.map((g) => g.lon.toFixed(1))).toEqual(["2.1", "2.2"]);
  });
});

describe("what differs from loaded data, and what differs between the new files", () => {
  const wp = (name: string, lat: number, lon: number) => ({ name, lat, lon, type: "FIXES" });
  const apt = (name: string, lat: number, lon: number) => ({ name, lat, lon, type: "AIRPORT" });
  const base: SctData = {
    waypoints: [wp("LOADD", 48, 2)],
    airports: [apt("LFAA", 48, 2)],
    runways: [],
  };
  const f1: SctData = {
    waypoints: [wp("LOADD", 40, 2), wp("NEWWW", 44, 0)],
    airports: [apt("LFAA", 40, 2), apt("LFNW", 44, 0)],
    runways: [],
  };
  const f2: SctData = {
    waypoints: [wp("NEWWW", 50, 5), wp("LOADD", 41, 2)],
    airports: [apt("LFNW", 50, 5)],
    runways: [],
  };
  it("a batch onto loaded data keeps the two apart", () => {
    const r = combineSct(base, [f1, f2]);
    expect(r.stats.elsewhere).toEqual(["LOADD"]); // the loaded fix stays
    expect(r.stats.between).toEqual(["NEWWW"]); // the first new file's stays
    expect(r.stats.airportsElsewhere).toEqual(["LFAA"]);
    expect(r.stats.airportsBetween).toEqual(["LFNW"]);
    expect(r.data.waypoints).toEqual([wp("LOADD", 48, 2), wp("NEWWW", 44, 0)]);
    expect(r.data.airports).toEqual([apt("LFAA", 48, 2), apt("LFNW", 44, 0)]);
    expect(r.stats.waypoints).toEqual({ before: 1, added: 1, already: 3, total: 2 });
  });
  it("with nothing loaded every difference is between the new files", () => {
    const r = combineSct(emptySct(), [base, f1, f2]);
    expect(r.stats.elsewhere).toEqual([]);
    expect(r.stats.between).toEqual(["LOADD", "NEWWW"]);
    expect(r.stats.airportsBetween).toEqual(["LFAA", "LFNW"]);
    // the other order keeps the other fix
    expect(combineSct(emptySct(), [f2, f1]).data.waypoints[0]).toEqual(wp("NEWWW", 50, 5));
  });
  it("a loaded runway the new file gives other ends or headings is named", () => {
    const loaded = parseSectorFile(sctText({ runways: [rwy("LFAA", "09", "27")] }));
    const same = parseSectorFile(sctText({ runways: [rwy("LFAA", "09", "27")] }));
    const moved = parseSectorFile(sctText({ runways: [rwy("LFAA", "09", "27", 48.3, 2.4)] }));
    expect(mergeSct(loaded, same).stats.runwaysChanged).toEqual([]);
    const r = mergeSct(loaded, moved);
    expect(r.stats.runwaysChanged).toEqual(["LFAA 09/27"]);
    expect(r.data.runways).toEqual(loaded.runways); // the loaded one stays
    expect(combineSct(loaded, [moved, moved]).stats.runwaysChanged).toEqual(["LFAA 09/27"]);
    // two new files that disagree on a runway nobody had loaded: not "loaded with other details"
    expect(combineSct(emptySct(), [same, moved]).stats.runwaysChanged).toEqual([]);
  });
  it("a batch names a loaded runway or position that ANY of its files changes, once", () => {
    const loaded = parseSectorFile(sctText({ runways: [rwy("LFAA", "09", "27")] }));
    const same = parseSectorFile(sctText({ runways: [rwy("LFAA", "09", "27")] }));
    const moved = parseSectorFile(sctText({ runways: [rwy("LFAA", "09", "27", 48.3, 2.4)] }));
    const twice = parseSectorFile(
      sctText({
        runways: [rwy("LFAA", "09", "27", 48.3, 2.4), rwy("LFAA", "09", "27", 48.6, 2.4)],
      }),
    );
    // the first file alone differs, the last one is the loaded runway again
    expect(combineSct(loaded, [moved, same]).stats.runwaysChanged).toEqual(["LFAA 09/27"]);
    expect(combineSct(loaded, [same, moved]).stats.runwaysChanged).toEqual(["LFAA 09/27"]);
    // one file that has the runway twice, both unlike the loaded one: named once
    expect(mergeSct(loaded, twice).stats.runwaysChanged).toEqual(["LFAA 09/27"]);

    const pos1 = parseESE(eseText({ positions: [position("LFFF_CTR", "128.100")] })) as EseData;
    const renamed = parseESE(
      eseText({ positions: ["LFFF_CTR:Paris Control:128.100:XX:X:LFXX:CTR:-:-:0000:0000"] }),
    ) as EseData;
    expect(combineEse(pos1, [renamed, clone(pos1)]).stats.positionsChanged).toEqual(["LFFF_CTR"]);
    expect(combineEse(pos1, [clone(pos1), renamed]).stats.positionsChanged).toEqual(["LFFF_CTR"]);
    expect(combineEse(pos1, [renamed, clone(renamed)]).stats.positionsChanged).toEqual([
      "LFFF_CTR",
    ]);
  });
  it("a runway loaded twice with other details: a new one is changed only when it is neither", () => {
    const both = parseSectorFile(
      sctText({ runways: [rwy("LFAA", "09", "27"), rwy("LFAA", "09", "27", 48.3, 2.4)] }),
    );
    const second = parseSectorFile(sctText({ runways: [rwy("LFAA", "09", "27", 48.3, 2.4)] }));
    const third = parseSectorFile(sctText({ runways: [rwy("LFAA", "09", "27", 48.6, 2.4)] }));
    expect(both.runways.length).toBe(2);
    expect(mergeSct(both, second).stats.runwaysChanged).toEqual([]);
    expect(mergeSct(both, third).stats.runwaysChanged).toEqual(["LFAA 09/27"]);
  });
  it("a loaded name at the loaded place, but not the loaded entry letter for letter, is told apart", () => {
    const wpt = (name: string, lat: number, lon: number, type = "FIXES") => ({
      name,
      lat,
      lon,
      type,
    });
    const loaded: SctData = {
      waypoints: [wpt("TGO", 48, 2, "VOR"), wpt("KILOA", 47, 1), wpt("SAMEE", 46, 1)],
      airports: [apt("LFAA", 48, 2)],
      runways: [],
    };
    const file: SctData = {
      waypoints: [
        wpt("TGO", 48, 2, "NDB"), // another type at the place
        wpt("KILOA", 47 + 0.03 / 60, 1), // 0.03 NM off: the same fix by the rule, not the same entry
        wpt("SAMEE", 46, 1), // the loaded entry
        wpt("LOADD", 40, 2), // not loaded: new
      ],
      airports: [apt("LFAA", 48 + 0.02 / 60, 2)],
      runways: [],
    };
    const r = mergeSct(loaded, file);
    expect(r.stats.elsewhere).toEqual([]);
    expect(r.stats.altered).toEqual(["TGO", "KILOA", "LFAA"]);
    expect(r.data.waypoints.slice(0, 3)).toEqual(loaded.waypoints); // what is loaded stays
    // a fix at another place is "elsewhere", never both
    const far = mergeSct(loaded, { ...emptySct(), waypoints: [wpt("TGO", 40, 2, "NDB")] });
    expect([far.stats.elsewhere, far.stats.altered]).toEqual([["TGO"], []]);
    // the file again changes nothing and differs in nothing
    expect(mergeSct(loaded, clone(loaded)).stats.altered).toEqual([]);
    // a loaded name with two entries: the new one is one of them
    const two: SctData = { ...loaded, waypoints: [...loaded.waypoints, wpt("TGO", 48, 2, "NDB")] };
    expect(mergeSct(two, file).stats.altered).toEqual(["KILOA", "LFAA"]);
    // in a batch: against loaded data only, each name once
    expect(combineSct(loaded, [file, file]).stats.altered).toEqual(["TGO", "KILOA", "LFAA"]);
    expect(combineSct(loaded, [file, clone(loaded)]).stats.altered).toEqual([
      "TGO",
      "KILOA",
      "LFAA",
    ]);
    expect(combineSct(loaded, [clone(loaded), file]).stats.altered).toEqual([
      "TGO",
      "KILOA",
      "LFAA",
    ]);
    expect(combineSct(emptySct(), [loaded, file]).stats.altered).toEqual([]);
    // a shift in longitude only is as much a difference as one in latitude
    expect(
      mergeSct(loaded, { ...emptySct(), waypoints: [wpt("SAMEE", 46, 1 + 0.02 / 60)] }).stats
        .altered,
    ).toEqual(["SAMEE"]);
    // a loaded name with two entries, the new one being the FIRST of them
    const firstOfTwo: SctData = {
      ...emptySct(),
      waypoints: [wpt("TGO", 48, 2, "VOR"), wpt("TGO", 48, 2, "NDB")],
    };
    expect(
      mergeSct(firstOfTwo, { ...emptySct(), waypoints: [wpt("TGO", 48, 2, "VOR")] }).stats.altered,
    ).toEqual([]);
    // a file that holds a name in two sections, loaded again, differs in nothing
    const twoSections = parseSectorFile(
      sctText({ vor: [["DUO", 48, 2]], fixes: [["DUO", 48, 2]] }),
    );
    expect(twoSections.waypoints.length).toBe(2);
    expect(mergeSct(twoSections, clone(twoSections)).stats.altered).toEqual([]);
    // it is the fix that is compared — name, type, place — not how the entry is written
    const written: SctData = {
      ...emptySct(),
      waypoints: [{ type: "VOR", lon: 2, lat: 48, name: "tgo", note: "from a bundle" }],
    };
    expect(
      mergeSct(written, { ...emptySct(), waypoints: [wpt("TGO", 48, 2, "VOR")] }).stats.altered,
    ).toEqual([]);
  });
  it("a name the new file holds twice is judged on both copies", () => {
    const wpt = (name: string, lat: number, lon: number, type = "FIXES") => ({
      name,
      lat,
      lon,
      type,
    });
    const loaded: SctData = { ...emptySct(), waypoints: [wpt("DUO", 48, 2, "VOR")] };
    const nearThenFar = { ...emptySct(), waypoints: [wpt("DUO", 48, 2, "NDB"), wpt("DUO", 43, 1)] };
    const farThenNear = { ...emptySct(), waypoints: [wpt("DUO", 43, 1), wpt("DUO", 48, 2, "NDB")] };
    const sameThenFar = { ...emptySct(), waypoints: [wpt("DUO", 48, 2, "VOR"), wpt("DUO", 43, 1)] };
    for (const f of [nearThenFar, farThenNear, sameThenFar]) {
      const st = mergeSct(loaded, f).stats;
      // one copy is far from the loaded fix: that is a clash, whatever the other copy is
      expect([st.elsewhere, st.altered]).toEqual([["DUO"], []]);
    }
    // through the parser: the file gives DUO as a VOR at the place and as a fix 300 NM off
    const file = parseSectorFile(sctText({ vor: [["DUO", 48, 2.0003]], fixes: [["DUO", 43, 1]] }));
    const st = mergeSct(parseSectorFile(sctText({ vor: [["DUO", 48, 2]] })), file).stats;
    expect([st.elsewhere, st.altered]).toEqual([["DUO"], []]);
  });
  it("a loaded position the new file gives another name is named", () => {
    const loaded = parseESE(eseText({ positions: [position("LFFF_CTR", "128.100")] })) as EseData;
    const renamed = parseESE(
      eseText({ positions: ["LFFF_CTR:Paris Control:128.100:XX:X:LFXX:CTR:-:-:0000:0000"] }),
    ) as EseData;
    expect(mergeEse(loaded, clone(loaded)).stats.positionsChanged).toEqual([]);
    const r = combineEse(loaded, [renamed]);
    expect(r.stats.positionsChanged).toEqual(["LFFF_CTR"]);
    expect(r.data.positions).toEqual(loaded.positions);
    expect(combineEse(emptyEse(), [loaded, renamed]).stats.positionsChanged).toEqual([]);
  });
});

// A file parsed today in which no sector is closed: a traced line and a circle.
const OPEN_ESE = (withCopx: boolean) =>
  parseESE(
    eseText({
      positions: [position("LFKK_APP", "121.100")],
      airspace: [
        "SECTORLINE:K1",
        `COORD:${dms(42, "N", "S", 3)}:${dms(9, "E", "W", 3)}`,
        `COORD:${dms(42.5, "N", "S", 3)}:${dms(9, "E", "W", 3)}`,
        "CIRCLE_SECTORLINE:K2:LFKK:20",
        "SECTOR:LFKK·TMA·000·195:00000:19500",
        "OWNER:XX",
        "BORDER:K1:K2",
        ...(withCopx ? [copx("ALPHA", "LFKK·TMA·000·195", "LFMM·M·000·195", "FL150")] : []),
      ],
    }),
  ) as EseData;

describe("oldEse — ESE data stored before 7.12.0", () => {
  const keyless = (d: EseData) => {
    d.copx = d.copx.map(({ climbLevel, descendLevel, nextFix, ...c }: any) => c);
    return d;
  };
  const unnumbered = (d: EseData, n = 6) => {
    for (const f of Object.keys(d.firBounds))
      d.firBounds[f] = d.firBounds[f].map((sg) => sg.slice(0, n));
    return d;
  };
  it("is told by COPX without climb levels, whatever the lines look like", () => {
    const now = A_ESE();
    expect(oldEse(now)).toBe(false);
    expect(oldEse(clone(now))).toBe(false); // after storage too
    expect(oldEse(keyless(clone(now)))).toBe("copx");
    expect(oldEse(unnumbered(keyless(clone(now))))).toBe("copx");
    expect(oldEse(unnumbered(keyless(clone(now)), 4))).toBe("copx");
    // one COPX of today's shape is a parse of today's
    const mixed = keyless(clone(now));
    mixed.copx.push(now.copx[0]);
    expect(oldEse(mixed)).toBe(false);
  });
  it("…or by FIR lines of which none carries a sector number", () => {
    const bare = () => ({ ...clone(A_ESE()), copx: [] }) as EseData;
    expect(oldEse(bare())).toBe(false);
    expect(oldEse(unnumbered(bare()))).toBe("lines");
    expect(oldEse(unnumbered(bare(), 4))).toBe("lines");
    // beside COPX of today's shape too: lists stored one by one can be of two ages
    expect(oldEse(unnumbered(clone(A_ESE())))).toBe("lines");
    // a numbered line in ANY FIR is enough: the first FIR alone does not decide
    const second = unnumbered(bare());
    second.firBounds.LFEE = bare().firBounds.LFEE;
    expect(Object.keys(second.firBounds)).toEqual(["LFFF", "LFEE"]);
    expect(oldEse(second)).toBe(false);
    const first = unnumbered(bare());
    first.firBounds.LFFF = bare().firBounds.LFFF;
    expect(oldEse(first)).toBe(false);
  });
  it("the mark stored with the data settles it: a file whose sectors are all open is not old data", () => {
    const x = OPEN_ESE(true);
    // the parser gives an open sector's line no number, and every COPX the key
    expect(x.firBounds.LFKK.map((sg) => sg.length)).toEqual([6]);
    expect(x.copx.length).toBe(1);
    expect("climbLevel" in x.copx[0]).toBe(true);
    // without the mark its lines look like old ones…
    expect(oldEse(x)).toBe("lines");
    expect(oldEse(OPEN_ESE(false))).toBe("lines");
    // …with it, it is what it is: data of today's shape
    expect(oldEse(x, ESE_GEN)).toBe(false);
    expect(oldEse(clone(x), ESE_GEN)).toBe(false);
    expect(oldEse(OPEN_ESE(false), ESE_GEN)).toBe(false);
    expect(oldEse(x, ESE_GEN + 1)).toBe(false);
    // anything else in its place is no mark
    for (const junk of [undefined, null, 0, ESE_GEN - 1, String(ESE_GEN), true, {}])
      expect([junk, oldEse(x, junk)]).toEqual([junk, "lines"]);
    expect(oldEse(keyless(clone(A_ESE())), 711)).toBe("copx");
    // COPX without the key are old data whatever the mark says: it settles the lines only
    expect(oldEse(keyless(clone(A_ESE())), ESE_GEN)).toBe("copx");
    expect(oldEse(keyless(clone(x)), ESE_GEN)).toBe("copx");
    // lines of an old parse beside COPX of today's, under a mark: the mark is believed
    // (the deck stores it only with lists that were stored together)
    const bare = unnumbered(clone(A_ESE()));
    expect([oldEse(bare), oldEse(bare, ESE_GEN)]).toEqual(["lines", false]);
    // COPX alone, no outline at all
    expect(oldEse({ ...emptyEse(), copx: x.copx })).toBe(false);
    expect(oldEse(keyless({ ...emptyEse(), copx: clone(x.copx) }))).toBe("copx");
  });
  it("is not said of data that has neither outlines nor COPX, nor of a file with one open sector", () => {
    expect(oldEse(emptyEse())).toBe(false);
    expect(oldEse(null)).toBe(false);
    expect(oldEse({ positions: [{ callsign: "X", freq: "1" }] } as any)).toBe(false);
    expect(oldEse(SPARSE_ESE())).toBe(false);
    // a COPX whose levels are not published still carries the key
    const a = A_ESE();
    expect(a.copx.every((c) => "climbLevel" in c)).toBe(true);
  });
  it("merging into such data is what the deck refuses: the mix would pass for new data", () => {
    const old = unnumbered(keyless(clone(A_ESE())));
    expect(oldEse(old)).toBe("copx");
    expect(oldEse(mergeEse(old, B_ESE()).data)).toBe(false);
  });
});

describe("the order a batch is taken in — the loaded file list first, the loaded lists where it cannot tell", () => {
  const wp = (name: string, lat: number, lon: number) => ({ name, lat, lon, type: "FIXES" });
  // three packages that reuse each other's point names; loaded P, then Q, then R
  const P: SctData = {
    ...emptySct(),
    waypoints: [wp("CF27", 48, 2), wp("CF09", 48.1, 2), wp("PONLY", 48.5, 2), wp("SHARE", 49, 3)],
  };
  const Q: SctData = {
    ...emptySct(),
    waypoints: [
      wp("CF27", 44, 0),
      wp("CF09", 44.1, 0),
      wp("FI09", 44.2, 0),
      wp("QONLY", 44.5, 0),
      wp("SHARE", 49, 3),
    ],
  };
  const R: SctData = {
    ...emptySct(),
    waypoints: [wp("CF27", 51, 5), wp("CF09", 51.1, 5), wp("FI09", 51.2, 5), wp("RONLY", 51.5, 5)],
  };
  const loaded = combineSct(emptySct(), [P, Q, R]).data;
  const perms = (l: number[]): number[][] =>
    l.length < 2
      ? [l]
      : l.flatMap((x, i) => perms([...l.slice(0, i), ...l.slice(i + 1)]).map((p) => [x, ...p]));
  /** The names of the picked files, in the order taken. */
  const taken = (was: SctData, listed: string[], picked: [string, SctData][]) =>
    sctTakeOrder(
      was,
      listed,
      picked.map(([name, data]) => ({ name, data })),
    ).map((i) => picked[i][0]);
  const p: [string, SctData] = ["P.sct", P];
  const q: [string, SctData] = ["Q.sct", Q];
  const r: [string, SctData] = ["R.sct", R];

  it("files the loaded list names are taken in its order, however they are picked", () => {
    const listed = ["P.sct", "Q.sct", "R.sct"];
    for (const perm of perms([0, 1, 2]))
      expect(
        taken(
          loaded,
          listed,
          perm.map((i) => [p, q, r][i]),
        ),
      ).toEqual(listed);
    // …and whatever the list says, even against what the data shows: it is what was done
    expect(taken(loaded, ["R.sct", "P.sct", "Q.sct"], [p, q, r])).toEqual([
      "R.sct",
      "P.sct",
      "Q.sct",
    ]);
    // two of the three
    expect(taken(loaded, listed, [r, p])).toEqual(["P.sct", "R.sct"]);
  });
  it("a newer cycle keeps its package's place in the list, whatever it changed", () => {
    // every fix of P somewhere else, one withdrawn, three new: nothing of it is as loaded
    const P2: SctData = {
      ...emptySct(),
      waypoints: [
        wp("CF27", 40, 9),
        wp("CF09", 40.1, 9),
        wp("SHARE", 40.2, 9),
        wp("N1", 1, 1),
        wp("N2", 2, 2),
        wp("N3", 3, 3),
      ],
    };
    expect(taken(loaded, ["P.sct", "Q.sct", "R.sct"], [r, q, ["P.sct", P2]])).toEqual([
      "P.sct",
      "Q.sct",
      "R.sct",
    ]);
  });
  it("a file the list does not name follows the ones it names, as picked, when the list has no entry left for it", () => {
    // P and Q loaded and named; R is new to it (whatever it shares with them)
    const pq = combineSct(emptySct(), [P, Q]).data;
    const listed = ["P.sct", "Q.sct"];
    expect(taken(pq, listed, [r, q, p])).toEqual(["P.sct", "Q.sct", "R.sct"]);
    // a file whose names are ALL loaded, picked with the newer copy of the one loaded package:
    // it was never loaded, so it is not put ahead — whatever the newer copy changed
    const sister: SctData = { ...emptySct(), waypoints: [wp("CF27", 48, 2), wp("PONLY", 48.5, 2)] };
    const P2: SctData = { ...P, waypoints: P.waypoints.map((w) => ({ ...w, lat: w.lat + 0.3 })) };
    for (const picked of [
      [
        ["S.sct", sister],
        ["P.sct", P2],
      ],
      [
        ["P.sct", P2],
        ["S.sct", sister],
      ],
    ] as [string, SctData][][])
      expect(taken(P, ["P.sct"], picked)).toEqual(["P.sct", "S.sct"]);
    // two new files: as picked
    const n1: SctData = { ...emptySct(), waypoints: [wp("XNEWW", 44, 0), wp("PONLY", 44.5, 0.5)] };
    const n2: SctData = { ...emptySct(), waypoints: [wp("XNEWW", 50, 5), wp("CF27", 40, 1)] };
    expect(
      taken(
        P,
        ["P.sct"],
        [
          ["N1.sct", n1],
          ["N2.sct", n2],
        ],
      ),
    ).toEqual(["N1.sct", "N2.sct"]);
    expect(
      taken(
        P,
        ["P.sct"],
        [
          ["N2.sct", n2],
          ["N1.sct", n1],
        ],
      ),
    ).toEqual(["N2.sct", "N1.sct"]);
  });
  it('"earlier data": the file that IS it takes its place, ahead of the ones loaded after', () => {
    const pq = combineSct(emptySct(), [P, Q]).data;
    const listed = [EARLIER, "Q.sct"];
    expect(taken(pq, listed, [q, p])).toEqual(["P.sct", "Q.sct"]);
    expect(taken(pq, listed, [p, q])).toEqual(["P.sct", "Q.sct"]);
    // and a REPLACE in that order is the loaded data again
    expect(combineSct(emptySct(), [P, Q]).data).toEqual(pq);
    // its next cycle — every fix moved, so no entry of it is as loaded — as well: it holds the names
    const P2: SctData = {
      ...emptySct(),
      waypoints: P.waypoints.map((w) => ({ ...w, lat: w.lat + 0.3 })),
    };
    expect(taken(pq, listed, [q, ["P.sct", P2]])).toEqual(["P.sct", "Q.sct"]);
    expect(taken(pq, listed, [["P.sct", P2], q])).toEqual(["P.sct", "Q.sct"]);
    // a list with no names at all is the same case
    expect(taken(P, [], [q, p])).toEqual(["P.sct", "Q.sct"]);
    // one entry, one file: a second look-alike is new, and follows
    const twin: SctData = { ...emptySct(), waypoints: [wp("CF27", 48, 2), wp("PONLY", 48.5, 2)] };
    expect(taken(P, [EARLIER], [["T.sct", twin], p, q])).toEqual(["P.sct", "T.sct", "Q.sct"]);
    expect(taken(P, [EARLIER], [p, ["T.sct", twin], q])).toEqual(["P.sct", "T.sct", "Q.sct"]);
  });
  it("an entry of the list stands for one file: a second look-alike is new, even where it holds more of a listed file's stretch", () => {
    const E: SctData = {
      ...emptySct(),
      waypoints: [wp("EA", 40, 1), wp("EB", 40, 2), wp("EC", 40, 3)],
    };
    const L: SctData = {
      ...emptySct(),
      waypoints: [wp("LA", 45, 1), wp("LB", 45, 2), wp("LC", 45, 3), wp("LD", 45, 4)],
    };
    const was = combineSct(emptySct(), [E, L]).data;
    // L's next cycle dropped LB and LC, moved LA and has two new fixes
    const L2: SctData = {
      ...emptySct(),
      waypoints: [wp("LD", 45, 4), wp("LA", 46, 1), wp("NA", 47, 1), wp("NB", 47, 2)],
    };
    // a file that was never loaded: every name of it is loaded, three of them from L's stretch
    const X: SctData = {
      ...emptySct(),
      waypoints: [wp("LA", 50, 1), wp("LB", 50, 2), wp("LC", 50, 3)],
    };
    const e: [string, SctData] = ["E.sct", E];
    const l2: [string, SctData] = ["L.sct", L2];
    const x: [string, SctData] = ["X.sct", X];
    for (const o of perms([0, 1, 2]))
      expect(
        taken(
          was,
          [EARLIER, "L.sct"],
          o.map((i) => [x, l2, e][i]),
        ),
      ).toEqual(["E.sct", "L.sct", "X.sct"]);
    // so LA is where L's next cycle has it, not where X does
    expect(
      combineSct(emptySct(), [E, L2, X]).data.waypoints.find((w) => w.name === "LA")?.lat,
    ).toBe(46);
  });
  it("listed files keep the list's order while another file is placed among them from the data", () => {
    const E: SctData = {
      ...emptySct(),
      waypoints: [wp("EA", 40, 1), wp("EB", 40, 2), wp("EC", 40, 3)],
    };
    const e: [string, SctData] = ["E.sct", E];
    // the lists were built E, P, Q — and the list says Q before P: it is what was done
    const was = combineSct(emptySct(), [E, P, Q]).data;
    for (const o of perms([0, 1, 2]))
      expect(
        taken(
          was,
          [EARLIER, "Q.sct", "P.sct"],
          o.map((i) => [p, q, e][i]),
        ),
      ).toEqual(["E.sct", "Q.sct", "P.sct"]);
    // and E after P where the lists show it there
    const pe = combineSct(emptySct(), [P, E, Q]).data;
    for (const o of perms([0, 1, 2]))
      expect(
        taken(
          pe,
          ["P.sct", "E_old.sct", "Q.sct"],
          o.map((i) => [p, q, e][i]),
        ),
      ).toEqual(["P.sct", "E.sct", "Q.sct"]);
  });
  it("what a file lost to one taken before it says nothing about the ones left", () => {
    // F2 lost two names to F1; F3 lost one to F2 and holds nothing else of its own
    const F1: SctData = {
      ...emptySct(),
      waypoints: [wp("AA", 40, 1), wp("AB", 40, 2), wp("AC", 40, 3)],
    };
    const F2: SctData = {
      ...emptySct(),
      waypoints: [wp("AA", 50, 1), wp("AB", 50, 2), wp("BB", 45, 2), wp("BA", 45, 1)],
    };
    const F3: SctData = { ...emptySct(), waypoints: [wp("BB", 45, 2), wp("BA", 55, 1)] };
    const was = combineSct(emptySct(), [F1, F2, F3]).data;
    const picked: [string, SctData][] = [
      ["1.sct", F1],
      ["2.sct", F2],
      ["3.sct", F3],
    ];
    for (const o of perms([0, 1, 2])) {
      const got = sctTakeOrder(
        was,
        ["x.sct", "y.sct", "z.sct"],
        o.map((i) => ({ name: picked[i][0], data: picked[i][1] })),
      ).map((i) => picked[o[i]]);
      expect(got.map(([n]) => n)).toEqual(["1.sct", "2.sct", "3.sct"]);
      expect(
        combineSct(
          emptySct(),
          got.map(([, d]) => d),
        ).data,
      ).toEqual(was);
    }
  });
  it("only a file that looks like a loaded package can take such a place: nearly all its names are loaded", () => {
    expect(LOADED_SHARE).toBe(0.9);
    const stock = Array.from({ length: 10 }, (_, i) => wp(`ST${i}`, 48, i / 10));
    const first: SctData = { ...emptySct(), waypoints: stock };
    const second: SctData = { ...emptySct(), waypoints: [wp("ST0", 44, 0), wp("SECND", 44, 1)] };
    const was = combineSct(emptySct(), [first, second]).data;
    const listed = [EARLIER, "S.sct"];
    const s2: [string, SctData] = ["S.sct", second];
    // a new cycle of the first package: nine of its ten names are loaded, one is new
    const nine: SctData = { ...emptySct(), waypoints: [...stock.slice(0, 9), wp("NEWWW", 40, 1)] };
    expect(taken(was, listed, [s2, ["F.sct", nine]])).toEqual(["F.sct", "S.sct"]);
    // eight of ten: a new file that happens to share names — it follows, as picked
    const eight: SctData = {
      ...emptySct(),
      waypoints: [...stock.slice(0, 8), wp("NEWWW", 40, 1), wp("NEWER", 41, 1)],
    };
    expect(taken(was, listed, [["F.sct", eight], s2])).toEqual(["S.sct", "F.sct"]);
    // a file none of whose names is loaded
    const bare = parseSectorFile(sctText({ runways: [rwy("LFAA", "09", "27")] }));
    expect(taken(was, listed, [["B.sct", bare], s2])).toEqual(["S.sct", "B.sct"]);
  });
  it("files come back under other names: the order is the one the loaded lists were built in", () => {
    const listed = ["P_2612.sct", "Q_2612.sct", "R_2612.sct"];
    const names = ["P_2613.sct", "Q_2613.sct", "R_2613.sct"];
    const files = [P, Q, R];
    for (const perm of perms([0, 1, 2])) {
      const picked = perm.map((i) => [names[i], files[i]] as [string, SctData]);
      expect([perm, taken(loaded, listed, picked)]).toEqual([perm, names]);
    }
    // one of them kept its name: the list places it, the lists the other two around it
    expect(
      taken(
        loaded,
        ["P_2612.sct", "Q.sct", "R_2612.sct"],
        [["R_2613.sct", R], q, ["P_2613.sct", P]],
      ),
    ).toEqual(["P_2613.sct", "Q.sct", "R_2613.sct"]);
  });
  it("is decided by amount: one entry a new cycle changed does not outweigh a package's stretch", () => {
    // a first package of 40 fixes, a second that shares 38 of them and adds 3
    const many = Array.from({ length: 40 }, (_, i) =>
      wp(`M${String(i).padStart(2, "0")}`, 48, i / 100),
    );
    const first: SctData = { ...emptySct(), waypoints: many };
    const second: SctData = {
      ...emptySct(),
      waypoints: [...many.slice(2), wp("S1", 44, 1), wp("S2", 44, 2), wp("S3", 44, 3)],
    };
    const was = combineSct(emptySct(), [first, second]).data;
    // the first one's next cycle dropped its very first fix and moved the second
    const next: SctData = { ...emptySct(), waypoints: [{ ...many[1], lat: 49 }, ...many.slice(2)] };
    for (const picked of [
      [
        ["B_new.sct", second],
        ["A_new.sct", next],
      ],
      [
        ["A_new.sct", next],
        ["B_new.sct", second],
      ],
    ] as [string, SctData][][])
      expect(taken(was, ["A_old.sct", "B_old.sct"], picked)).toEqual(["A_new.sct", "B_new.sct"]);
  });
  it("a small package loaded first is still first, however much bigger the second; a name both hold tells by its entry", () => {
    const small: SctData = { ...emptySct(), waypoints: [wp("AAAAA", 48, 2), wp("CF27", 48, 2)] };
    const big: SctData = {
      ...emptySct(),
      waypoints: [
        wp("AAAAA", 48, 2),
        wp("CF27", 44, 0),
        ...Array.from({ length: 300 }, (_, i) =>
          wp(`B${String(i).padStart(4, "0")}`, 44 + i / 1000, 0),
        ),
      ],
    };
    const listed = ["s_old.sct", "b_old.sct"];
    const sb = combineSct(emptySct(), [small, big]).data;
    expect(
      taken(sb, listed, [
        ["b.sct", big],
        ["s.sct", small],
      ]),
    ).toEqual(["s.sct", "b.sct"]);
    expect(
      taken(sb, listed, [
        ["s.sct", small],
        ["b.sct", big],
      ]),
    ).toEqual(["s.sct", "b.sct"]);
    const bs = combineSct(emptySct(), [big, small]).data;
    expect(
      taken(bs, listed, [
        ["s.sct", small],
        ["b.sct", big],
      ]),
    ).toEqual(["b.sct", "s.sct"]);
  });
  it("where one file holds everything another does, either order gives the loaded data", () => {
    // S was loaded first; P0, loaded last, holds all of it; P1 clashes with both on XONE
    const S: SctData = { ...emptySct(), waypoints: [wp("XONE", 48, 2), wp("SFIX", 47, 1)] };
    const P1: SctData = { ...emptySct(), waypoints: [wp("XONE", 44, 0), wp("P1OWN", 44, 1)] };
    const P0: SctData = {
      ...emptySct(),
      waypoints: [wp("XONE", 48, 2), wp("SFIX", 47, 1), wp("P0OWN", 46, 1)],
    };
    const was = combineSct(emptySct(), [S, P1, P0]).data;
    const files: [string, SctData][] = [
      ["s.sct", S],
      ["p1.sct", P1],
      ["p0.sct", P0],
    ];
    for (const listed of [["a.sct", "b.sct", "c.sct"], [EARLIER], []])
      for (const perm of perms([0, 1, 2])) {
        const picked = perm.map((i) => files[i]);
        const order = sctTakeOrder(
          was,
          listed,
          picked.map(([name, data]) => ({ name, data })),
        );
        const after = combineSct(
          emptySct(),
          order.map((i) => picked[i][1]),
        ).data;
        const c = sctChanged(was, after);
        expect([listed, perm, [...c.fixes]]).toEqual([listed, perm, []]);
      }
  });
  it("airports and runways are read as well, by name and by entry", () => {
    const a = parseSectorFile(
      sctText({ airports: [["LFAA", 48.1, 2.1]], runways: [rwy("LFAA", "09", "27")] }),
    );
    const b = parseSectorFile(
      sctText({ airports: [["LFBA", 44.1, 0.1]], runways: [rwy("LFBA", "14", "32")] }),
    );
    const listed = ["x.sct", "y.sct"];
    const pick = (x: SctData, y: SctData) =>
      [
        ["1.sct", x],
        ["2.sct", y],
      ] as [string, SctData][];
    expect(taken(combineSct(emptySct(), [a, b]).data, listed, pick(b, a))).toEqual([
      "2.sct",
      "1.sct",
    ]);
    expect(taken(combineSct(emptySct(), [b, a]).data, listed, pick(b, a))).toEqual([
      "1.sct",
      "2.sct",
    ]);
    // airports alone; one airport name at two places (the loaded entry is the first file's)
    const a2 = parseSectorFile(sctText({ airports: [["LFAA", 48.1, 2.1]] }));
    const b2 = parseSectorFile(sctText({ airports: [["LFAA", 44.9, 0.9]] }));
    expect(taken(combineSct(emptySct(), [a2, b2]).data, listed, pick(b2, a2))).toEqual([
      "2.sct",
      "1.sct",
    ]);
    expect(taken(combineSct(emptySct(), [b2, a2]).data, listed, pick(b2, a2))).toEqual([
      "1.sct",
      "2.sct",
    ]);
    // two files that differ in one runway's details only
    const r1 = parseSectorFile(sctText({ runways: [rwy("LFAA", "09", "27")] }));
    const r2 = parseSectorFile(sctText({ runways: [rwy("LFAA", "09", "27", 48.3, 2.4)] }));
    expect(taken(combineSct(emptySct(), [r1, r2]).data, listed, pick(r2, r1))).toEqual([
      "2.sct",
      "1.sct",
    ]);
    expect(taken(combineSct(emptySct(), [r2, r1]).data, listed, pick(r2, r1))).toEqual([
      "1.sct",
      "2.sct",
    ]);
  });
  it("one file, no file, nothing loaded", () => {
    expect(taken(loaded, [EARLIER], [q])).toEqual(["Q.sct"]);
    expect(sctTakeOrder(loaded, [EARLIER], [])).toEqual([]);
    expect(taken(emptySct(), [], [q, p])).toEqual(["Q.sct", "P.sct"]);
  });

  describe("ESE files", () => {
    const takenEse = (was: EseData, listed: string[], picked: [string, EseData][]) =>
      eseTakeOrder(
        was,
        listed,
        picked.map(([name, data]) => ({ name, data })),
      ).map((i) => picked[i][0]);
    const ab = combineEse(emptyEse(), [A_ESE(), B_ESE()]).data;
    const a: [string, EseData] = ["A.ese", A_ESE()];
    const b: [string, EseData] = ["B.ese", B_ESE()];
    it("by the list; by the loaded lists under other names and for earlier data", () => {
      expect(takenEse(ab, ["A.ese", "B.ese"], [b, a])).toEqual(["A.ese", "B.ese"]);
      expect(takenEse(ab, ["B.ese", "A.ese"], [a, b])).toEqual(["B.ese", "A.ese"]);
      expect(takenEse(ab, [EARLIER, "B.ese"], [b, a])).toEqual(["A.ese", "B.ese"]);
      expect(takenEse(ab, ["a_old.ese", "b_old.ese"], [b, a])).toEqual(["A.ese", "B.ese"]);
      const ba = combineEse(emptyEse(), [B_ESE(), A_ESE()]).data;
      expect(takenEse(ba, ["a_old.ese", "b_old.ese"], [a, b])).toEqual(["B.ese", "A.ese"]);
    });
    it("a next cycle with revised STARs and a renamed position keeps its place", () => {
      const A2 = parseESE(
        eseText({
          positions: [
            position("LFAA_TWR", "118.100"),
            "LFFF_CTR:Paris Control:128.100:XX:X:LFXX:CTR:-:-:0000:0000",
          ],
          stars: [
            star("LFAA", "09", "ALPHA1A", "ALPHA BRAVO 20LOC DELTA"),
            star("LFAA", "27", "ALPHA1B", "ALPHA BRAVO DELTA"),
          ],
          airspace: [sector("LFFF", "A", [48, 2, 49, 3]), sector("LFEE", "E", [48, 4, 49, 5])],
          gates: [gate("LFAA", "A1", 48.1, 2.1), gate("LFAA", "A2", 48.1, 2.101)],
        }),
      ) as EseData;
      const a2: [string, EseData] = ["A.ese", A2];
      expect(takenEse(ab, ["A.ese", "B.ese"], [b, a2])).toEqual(["A.ese", "B.ese"]);
      expect(takenEse(ab, [EARLIER, "B.ese"], [b, a2])).toEqual(["A.ese", "B.ese"]);
      expect(takenEse(ab, ["a_old.ese", "b_old.ese"], [b, ["A_new.ese", A2]])).toEqual([
        "A_new.ese",
        "B.ese",
      ]);
      // only A loaded: B is new and follows, whichever way round they are picked
      expect(takenEse(A_ESE(), ["A.ese"], [b, a2])).toEqual(["A.ese", "B.ese"]);
      expect(takenEse(A_ESE(), ["A.ese"], [a2, b])).toEqual(["A.ese", "B.ese"]);
    });
    it("the share goes by position keys and STAR names together; entries decide where names tie", () => {
      // same position key and STAR names in both files, other details: the loaded entries are the first file's
      const one = parseESE(
        eseText({
          positions: [position("LFFF_CTR", "128.100")],
          stars: [star("LFAA", "09", "ALPHA1A", "ALPHA BRAVO")],
        }),
      ) as EseData;
      const two = parseESE(
        eseText({
          positions: ["LFFF_CTR:Paris Control:128.100:XX:X:LFXX:CTR:-:-:0000:0000"],
          stars: [star("LFAA", "09", "ALPHA1A", "ALPHA CHARL")],
        }),
      ) as EseData;
      const listed = ["x.ese", "y.ese"];
      const f1: [string, EseData] = ["1.ese", one];
      const f2: [string, EseData] = ["2.ese", two];
      expect(takenEse(combineEse(emptyEse(), [one, two]).data, listed, [f2, f1])).toEqual([
        "1.ese",
        "2.ese",
      ]);
      expect(takenEse(combineEse(emptyEse(), [two, one]).data, listed, [f1, f2])).toEqual([
        "2.ese",
        "1.ese",
      ]);
      // a file with most STAR names loaded but few of its positions is not a loaded package, nor the reverse
      const base = parseESE(
        eseText({
          positions: Array.from({ length: 10 }, (_, i) => position(`LF${i}A_TWR`, "118.100")),
          stars: Array.from({ length: 10 }, (_, i) =>
            star("LFAA", "09", `ALPHA${i}A`, "ALPHA BRAVO"),
          ),
        }),
      ) as EseData;
      const starsOnly = parseESE(
        eseText({
          positions: Array.from({ length: 10 }, (_, i) => position(`LX${i}B_TWR`, "119.100")),
          stars: Array.from({ length: 10 }, (_, i) =>
            star("LFAA", "09", `ALPHA${i}A`, "ALPHA BRAVO"),
          ),
        }),
      ) as EseData;
      const posOnly = parseESE(
        eseText({
          positions: Array.from({ length: 10 }, (_, i) => position(`LF${i}A_TWR`, "118.100")),
          stars: Array.from({ length: 10 }, (_, i) =>
            star("LFBB", "14", `BRAVO${i}B`, "ALPHA BRAVO"),
          ),
        }),
      ) as EseData;
      const other = parseESE(eseText({ positions: [position("LFZZ_TWR", "120.100")] })) as EseData;
      for (const f of [base, starsOnly, posOnly])
        expect([f.positions.length, f.stars.length]).toEqual([10, 10]);
      const was = combineEse(emptyEse(), [base, other]).data;
      const o: [string, EseData] = ["O.ese", other];
      for (const half of [starsOnly, posOnly])
        expect(takenEse(was, [EARLIER, "O.ese"], [["H.ese", half], o])).toEqual(["O.ese", "H.ese"]);
      expect(takenEse(was, [EARLIER, "O.ese"], [["H.ese", clone(base)], o])).toEqual([
        "H.ese",
        "O.ese",
      ]);
    });
    it("a file of sectors and COPX only has no names to be judged by: its lines decide", () => {
      const lines = parseESE(
        eseText({ airspace: [copx("ZULU", "LFFF·A·000·195", "LFEE·E·000·195", "FL110")] }),
      ) as EseData;
      expect(lines.positions.length + lines.stars.length).toBe(0);
      const l: [string, EseData] = ["L.ese", lines];
      const listed = ["x.ese", "y.ese"];
      expect(takenEse(combineEse(emptyEse(), [lines, A_ESE()]).data, listed, [a, l])).toEqual([
        "L.ese",
        "A.ese",
      ]);
      expect(takenEse(combineEse(emptyEse(), [A_ESE(), lines]).data, listed, [l, a])).toEqual([
        "A.ese",
        "L.ese",
      ]);
    });
  });

  it("with the files that were loaded, whatever the list knows of them, a REPLACE is the loaded data again (seeded)", () => {
    let seed = 2613;
    const rnd = (n: number) => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) % n;
    };
    let runs = 0;
    let exact = 0;
    for (let t = 0; t < 150; t++) {
      // each package: some names of a common stock (at its own places or shared ones) and maybe some of its own
      const pack = (tag: string, at: number): SctData => ({
        ...emptySct(),
        waypoints: [
          ...Array.from({ length: 10 }, (_, i) => i)
            .filter(() => rnd(2))
            .map((i) => wp(`S${i}`, rnd(3) ? at + i / 100 : 30 + i, rnd(2))),
          ...Array.from({ length: rnd(4) }, (_, i) => wp(`${tag}${i}`, at, i)),
        ],
      });
      const n = 2 + rnd(3);
      const files = Array.from({ length: n }, (_, i) => pack("WXYZ"[i], 40 + 3 * i)).filter(
        (f) => f.waypoints.length,
      );
      if (files.length < 2) continue;
      const names = files.map((_, i) => `F${i}.sct`);
      const was = combineSct(emptySct(), files).data;
      const lists = [
        names, // the list names them all
        names.map((x) => `old_${x}`), // every one under another name
        [EARLIER, ...names.slice(1)], // the first one is earlier data
        names.map((x, i) => (i % 2 ? x : `old_${x}`)), // some renamed
      ];
      const ids = files.map((_, i) => i);
      for (const listed of lists)
        for (const perm of perms(ids)) {
          const picked = perm.map((i) => ({ name: names[i], data: files[i] }));
          const order = sctTakeOrder(was, listed, picked);
          expect([...order].sort()).toEqual(ids);
          const after = combineSct(
            emptySct(),
            order.map((i) => picked[i].data),
          ).data;
          const c = sctChanged(was, after);
          expect([t, listed, perm, [...c.fixes]]).toEqual([t, listed, perm, []]);
          if (JSON.stringify(order.map((i) => picked[i].name)) === JSON.stringify(names)) exact++;
          runs++;
        }
    }
    expect(runs).toBeGreaterThan(2000);
    // and mostly in the very order they were loaded in (not where one file holds all another does)
    expect(exact / runs).toBeGreaterThan(0.6);
  });
});

describe("sctChanged / eseChanged — what a REPLACE would change of what is loaded", () => {
  const wp = (name: string, lat: number, lon: number, type = "FIXES") => ({ name, lat, lon, type });
  const loaded: SctData = {
    waypoints: [
      wp("DUO", 48, 2, "VOR"),
      wp("DUO", 48.4, 2.4, "NDB"),
      wp("KEPT", 47, 1),
      wp("GONE", 46, 1),
    ],
    airports: [{ name: "LFAA", lat: 48, lon: 2, type: "AIRPORT" }],
    runways: parseSectorFile(sctText({ runways: [rwy("LFAA", "09", "27")] })).runways,
  };
  it("a name is the same only with as many entries as before, each where its counterpart is", () => {
    const fixes = (waypoints: any[]) => [...sctChanged(loaded, { ...emptySct(), waypoints }).fixes];
    expect(fixes(clone(loaded.waypoints))).toEqual([]);
    // a rounding apart is the same place; the type does not move a fix
    expect(fixes([wp("DUO", 48, 2.0003), wp("DUO", 48.4, 2.4), wp("KEPT", 47, 1)])).toEqual([]);
    // half a mile is a move
    expect(fixes([wp("KEPT", 47 + 0.5 / 60, 1)])).toEqual(["KEPT"]);
    expect([
      ...sctChanged(loaded, {
        ...emptySct(),
        airports: [{ name: "LFAA", lat: 48, lon: 2.0003, type: "AIRPORT" }],
      }).airports,
    ]).toEqual([]);
    // one of its two places gone: the first entry (most readers) or the last (one reader) is another
    expect(fixes([wp("DUO", 48.4, 2.4)])).toEqual(["DUO"]);
    expect(fixes([wp("DUO", 48, 2)])).toEqual(["DUO"]);
    // the two the other way round
    expect(fixes([wp("DUO", 48.4, 2.4), wp("DUO", 48, 2)])).toEqual(["DUO"]);
    // a third place added
    expect(fixes([wp("DUO", 48, 2), wp("DUO", 48.4, 2.4), wp("DUO", 40, 1)])).toEqual(["DUO"]);
    // moved; lower case is the same name; a name that is not loaded, or no longer there, is not "changed"
    expect(fixes([wp("kept", 47.5, 1), wp("NEWWW", 40, 1)])).toEqual(["KEPT"]);
  });
  it("airports by place, runways and positions by their details", () => {
    const moved = parseSectorFile(
      sctText({ airports: [["LFAA", 44.9, 0.9]], runways: [rwy("LFAA", "09", "27", 48.3, 2.4)] }),
    );
    const c = sctChanged(loaded, moved);
    expect([[...c.fixes], [...c.airports], [...c.runways]]).toEqual([[], ["LFAA"], ["LFAA 09/27"]]);
    const same = sctChanged(loaded, clone(loaded));
    expect([[...same.fixes], [...same.airports], [...same.runways]]).toEqual([[], [], []]);
    const one = parseESE(eseText({ positions: [position("LFFF_CTR", "128.100")] })) as EseData;
    const renamed = parseESE(
      eseText({ positions: ["LFFF_CTR:Paris Control:128.100:XX:X:LFXX:CTR:-:-:0000:0000"] }),
    ) as EseData;
    expect([...eseChanged(one, renamed).positions]).toEqual(["LFFF_CTR"]);
    expect([...eseChanged(one, clone(one)).positions]).toEqual([]);
    expect([...eseChanged(one, emptyEse()).positions]).toEqual([]);
  });
  it("after a REPLACE in the order the data was built in, nothing of it is changed", () => {
    const files = [A_SCT(), B_SCT()];
    const was = combineSct(emptySct(), files).data;
    const right = sctChanged(was, combineSct(emptySct(), files).data);
    expect([right.fixes.size, right.airports.size, right.runways.size]).toEqual([0, 0, 0]);
    // the other way round the names the two place differently go to the other file
    const wrong = sctChanged(was, combineSct(emptySct(), [B_SCT(), A_SCT()]).data);
    expect([...wrong.fixes].sort()).toEqual(["20LOC", "ABC"]);
    expect([...wrong.airports]).toEqual(["LFAA"]);
  });
});

describe("starsThrough — the procedures a clashing name touches", () => {
  it("counts the STARs and names their airports once", () => {
    const stars = B_ESE().stars;
    expect(starsThrough(stars, ["20LOC"])).toEqual({ count: 1, airports: ["LFAA"] });
    expect(starsThrough(stars, ["charl", "NEWV"])).toEqual({
      count: 2,
      airports: ["LFAA", "LFBA"],
    });
    // three STARs through the name, two of them of one airport: counted each, the airport named once
    const three = [
      { airport: "LFAA", waypoints: ["ALPHA", "X1"] },
      { airport: "lfaa", waypoints: ["BRAVO", "x1"] },
      { airport: "LFAB", waypoints: ["X1"] },
      { airport: "LFAC", waypoints: ["OTHER"] },
    ];
    expect(starsThrough(three, ["X1"])).toEqual({ count: 3, airports: ["LFAA", "LFAB"] });
    expect(starsThrough([{ waypoints: ["X1"] }], ["X1"])).toEqual({ count: 1, airports: [] });
    expect(starsThrough(stars, [])).toEqual({ count: 0, airports: [] });
    expect(starsThrough(stars, ["NOPE"])).toEqual({ count: 0, airports: [] });
    expect(starsThrough(undefined as any, ["X"])).toEqual({ count: 0, airports: [] });
  });
});

describe("several files, and the same file again", () => {
  it("a batch is the files merged one after the other, first file first", () => {
    const one = combineSct(emptySct(), [A_SCT(), B_SCT()]);
    expect(one.data).toEqual(mergeSct(A_SCT(), B_SCT()).data);
    expect(one.stats.waypoints).toEqual({ before: 0, added: 11, already: 4, total: 11 });
    // nothing was loaded: the two files disagree with each other, not with loaded data
    expect(one.stats.elsewhere).toEqual([]);
    expect(one.stats.between).toEqual(["ABC", "20LOC"]);
    expect(one.stats.airportsBetween).toEqual(["LFAA"]);
    const other = combineSct(emptySct(), [B_SCT(), A_SCT()]);
    expect(other.data.waypoints.find((w) => w.name === "ABC").type).toBe("NDB"); // B was first
    expect(other.data.waypoints.length).toBe(one.data.waypoints.length);

    const e = combineEse(emptyEse(), [A_ESE(), B_ESE()]);
    expect(e.data).toEqual(mergeEse(A_ESE(), B_ESE()).data);
    // LFFF came with the first file of the batch and grew with the second: new, not joined
    expect(e.stats.firs).toEqual({
      before: 0,
      total: 3,
      added: ["LFFF", "LFEE", "LFBB"],
      joined: [],
    });
  });
  it("onto loaded data, a batch says what was joined", () => {
    const e = combineEse(A_ESE(), [B_ESE()]);
    expect(e.stats.firs.joined).toEqual(["LFFF"]);
    expect(e.stats.firs.added).toEqual(["LFBB"]);
  });
  it("onto loaded data: the loaded lists first and whole, then what is new (written out)", () => {
    const s = combineSct(A_SCT(), [B_SCT()]);
    expect(s.data.waypoints.map((w) => `${w.type}:${w.name}`)).toEqual([
      "VOR:ABC",
      "VOR:TWICE",
      "NDB:NB",
      "FIXES:ALPHA",
      "FIXES:BRAVO",
      "FIXES:20LOC",
      "FIXES:TWICE",
      "FIXES:SHARE",
      "VOR:NEWV",
      "FIXES:CHARL",
      "FIXES:NEWV",
    ]);
    expect(s.data.airports.map((a) => `${a.name}@${a.lat.toFixed(1)}`)).toEqual([
      "LFAA@48.1",
      "LFAB@48.6",
      "LFBA@44.1",
    ]);
    expect(s.data.runways.map((r) => `${r.airport} ${r.ident1}`)).toEqual([
      "LFAA 09",
      "LFAA 09",
      "LFAB 04",
      "LFBA 14",
      "LFBA 14",
    ]);
    expect(s.stats.waypoints).toEqual({ before: 8, added: 3, already: 4, total: 11 });
    expect(s.stats.airports).toEqual({ before: 2, added: 1, already: 2, total: 3 });
    expect(s.stats.elsewhere).toEqual(["ABC", "20LOC"]);
    expect(s.stats.airportsElsewhere).toEqual(["LFAA"]);
    // three files: `already` adds up over the batch, the clash names are everyone's
    const three = combineSct(A_SCT(), [B_SCT(), B_SCT()]);
    expect(three.stats.waypoints).toEqual({ before: 8, added: 3, already: 11, total: 11 });
    expect(three.stats.elsewhere).toEqual(["ABC", "20LOC"]);
    expect(three.stats.airportsElsewhere).toEqual(["LFAA"]);

    const e = combineEse(A_ESE(), [B_ESE()]);
    expect(e.data.positions.map((p) => p.callsign)).toEqual(["LFAA_TWR", "LFFF_CTR", "LFBA_TWR"]);
    expect(e.data.stars.map((x) => `${x.airport}/${x.name}/${x.waypoints.at(-1)}`)).toEqual([
      "LFAA/ALPHA1A/20LOC",
      "LFAA/ALPHA1B/BRAVO",
      "LFAA/ALPHA1B/CHARL",
      "LFBA/CHARL1C/NEWV",
    ]);
    expect(e.data.copx.map((c) => `${c.fix} ${c.level}`)).toEqual([
      "ALPHA 15000",
      "ALPHA 15000",
      "CHARL 17000",
    ]);
    expect(e.data.gates.map((g) => `${g.icao}:${g.label}`)).toEqual([
      "LFAA:A1",
      "LFAA:A2",
      "LFBA:B1",
    ]);
    expect(e.stats.copx).toEqual({ before: 2, added: 1, already: 1, total: 3 });
    expect(e.stats.positionsChanged).toEqual([]);
  });
  it("merging a file that is loaded changes nothing — once or many times", () => {
    const a = A_SCT(),
      ae = A_ESE();
    expect(combineSct(a, [A_SCT()]).data).toEqual(a);
    expect(combineSct(a, [A_SCT()]).stats.waypoints).toEqual({
      before: 8,
      added: 0,
      already: 8,
      total: 8,
    });
    expect(combineEse(ae, [A_ESE()]).data).toEqual(ae);
    const ab = combineSct(a, [B_SCT()]).data;
    const abe = combineEse(ae, [B_ESE()]).data;
    expect(combineSct(ab, [B_SCT(), A_SCT(), B_SCT()]).data).toEqual(ab);
    expect(combineEse(abe, [B_ESE(), A_ESE(), B_ESE()]).data).toEqual(abe);
    expect(combineEse(abe, [B_ESE()]).stats.firs).toEqual({
      before: 3,
      total: 3,
      added: [],
      joined: [],
    });
  });
  it("survives storage: merged data read back from JSON merges the same", () => {
    const abe = combineEse(A_ESE(), [B_ESE()]).data;
    expect(combineEse(clone(abe), [B_ESE()]).data).toEqual(abe);
  });
  it("missing lists (data from an old bundle) are empty lists", () => {
    const r = combineSct({} as SctData, [A_SCT()]);
    expect(r.data).toEqual(A_SCT());
    const e = combineEse({ positions: [{ callsign: "X", freq: "1" }] } as any, [A_ESE()]);
    expect(e.data.positions.length).toBe(3);
    expect(e.data.stars).toEqual(A_ESE().stars);
  });
});

describe("helpers", () => {
  it("fileList: a merge adds to the list, anything else starts it", () => {
    expect(fileList(["a.sct"], ["b.sct"], true)).toEqual(["a.sct", "b.sct"]);
    expect(fileList(["a.sct"], ["b.sct"], false)).toEqual(["b.sct"]);
    expect(fileList(["a.sct"], ["a.sct", "b.sct"], true)).toEqual(["a.sct", "b.sct"]);
    // data loaded before names were kept is still in there
    expect(fileList(undefined, ["b.sct"], true)).toEqual([EARLIER, "b.sct"]);
    expect(fileList([], ["b.sct"], true)).toEqual([EARLIER, "b.sct"]);
    expect(fileList("nonsense", ["b.sct"], true)).toEqual([EARLIER, "b.sct"]);
    expect(fileList([EARLIER, "b.sct"], ["c.sct"], true)).toEqual([EARLIER, "b.sct", "c.sct"]);
  });
  it("namedFirst: published names before procedure points, order kept within each", () => {
    expect(namedFirst(["20LOC", "CF27", "ALBER", "BUR", "D123A", "MOPIL", "B"])).toEqual([
      "ALBER",
      "MOPIL",
      "BUR",
      "20LOC",
      "CF27",
      "D123A",
      "B",
    ]);
  });
  it("storedChars is what JSON takes", () => {
    expect(storedChars([{ a: 1 }])).toBe(9); // [{"a":1}]
    expect(storedChars(undefined)).toBe(4);
  });
});

// ---------- real packages (never in this repository) ----------
const SECTORS = process.env.SBX_SECTORS || "";
const NAMES = (process.env.SBX_SECTOR_FILES || "")
  .split(",")
  .map((s) => s.trim().replace(/\.sct$/i, ""))
  .filter(Boolean);
const real =
  SECTORS &&
  NAMES.length >= 2 &&
  NAMES.every(
    (n) => existsSync(join(SECTORS, `${n}.sct`)) && existsSync(join(SECTORS, `${n}.ese`)),
  );
describe.skipIf(!real)("real packages (SBX_SECTORS, SBX_SECTOR_FILES=A,B)", () => {
  const rd = (f: string) => readFileSync(join(SECTORS, f), "utf8");
  const load = () => ({
    sct: NAMES.map((n) => parseSectorFile(rd(`${n}.sct`))),
    ese: NAMES.map((n) => parseESE(rd(`${n}.ese`)) as EseData),
  });
  it("one file is the parser's result; merging is repeatable; loaded names keep their place", () => {
    const { sct, ese } = load();
    expect(JSON.stringify(combineSct(emptySct(), [sct[0]]).data)).toBe(JSON.stringify(sct[0]));
    expect(JSON.stringify(combineEse(emptyEse(), [ese[0]]).data)).toBe(JSON.stringify(ese[0]));
    const ab = combineSct(sct[0], sct.slice(1));
    const abe = combineEse(ese[0], ese.slice(1));
    expect(combineSct(ab.data, sct).data).toEqual(ab.data);
    expect(combineEse(abe.data, ese).data).toEqual(abe.data);
    const f0 = firstOf(sct[0].waypoints),
      f1 = firstOf(ab.data.waypoints),
      l0 = lastOf(sct[0].waypoints),
      l1 = lastOf(ab.data.waypoints);
    let moved = 0;
    for (const [n, w] of f0) if (f1.get(n) !== w) moved++;
    for (const [n, w] of l0) if (l1.get(n) !== w) moved++;
    expect(moved).toBe(0);
    expect(ab.data.waypoints.length).toBeGreaterThan(sct[0].waypoints.length);
  });
  it("picked in any order, the files are taken in the order they were loaded in", () => {
    const { sct, ese } = load();
    const ab = combineSct(emptySct(), sct).data;
    const abe = combineEse(emptyEse(), ese).data;
    const all = [...sct.keys()];
    const back = [...all].reverse();
    const sctNames = NAMES.map((x) => `${x}.sct`);
    const eseNames = NAMES.map((x) => `${x}.ese`);
    const pick = <T>(names: string[], data: T[], order: number[]) =>
      order.map((i) => ({ name: names[i], data: data[i] }));
    const takenNames = (order: number[], picked: { name: string }[]) =>
      order.map((i) => picked[i].name);
    // by the list, under other names, and with the first package as earlier data
    for (const listed of [
      sctNames,
      sctNames.map((x) => `old_${x}`),
      [EARLIER, ...sctNames.slice(1)],
    ])
      for (const o of [all, back]) {
        const picked = pick(sctNames, sct, o);
        expect(takenNames(sctTakeOrder(ab, listed, picked), picked)).toEqual(sctNames);
      }
    for (const listed of [
      eseNames,
      eseNames.map((x) => `old_${x}`),
      [EARLIER, ...eseNames.slice(1)],
    ])
      for (const o of [all, back]) {
        const picked = pick(eseNames, ese, o);
        expect(takenNames(eseTakeOrder(abe, listed, picked), picked)).toEqual(eseNames);
      }
    // a REPLACE by all of them in that order stores what is loaded, to the letter, and changes none of it
    expect(JSON.stringify(combineSct(emptySct(), sct).data)).toBe(JSON.stringify(ab));
    const same = sctChanged(ab, ab);
    expect([same.fixes.size, same.airports.size, same.runways.size]).toEqual([0, 0, 0]);
    expect(eseChanged(abe, abe).positions.size).toBe(0);
    // taken the other way round, the names the packages place differently would move
    const flipped = sctChanged(
      ab,
      combineSct(
        emptySct(),
        back.map((i) => sct[i]),
      ).data,
    );
    expect(flipped.fixes.size).toBe(combineSct(sct[0], sct.slice(1)).stats.elsewhere.length);
    expect(combineSct(ab, sct).stats.altered).toEqual([]);
  });
  it("a next cycle of the first package keeps its place: named, as earlier data, renamed, and with only it loaded", () => {
    const { sct, ese } = load();
    const ab = combineSct(emptySct(), sct).data;
    const abe = combineEse(emptyEse(), ese).data;
    const sctNames = NAMES.map((x) => `${x}.sct`);
    const eseNames = NAMES.map((x) => `${x}.ese`);
    // a tenth of its fixes moved; a third of its STARs revised, a quarter of its positions renamed
    const next = clone(sct[0]);
    next.waypoints.forEach((w: any, i: number) => {
      if (i % 10 === 0) w.lat += 0.5;
    });
    const nextEse = clone(ese[0]);
    nextEse.stars.forEach((s2: any, i: number) => {
      if (i % 3 === 0) s2.waypoints = [...s2.waypoints, "ZZNEW"];
    });
    nextEse.positions.forEach((p: any, i: number) => {
      if (i % 4 === 0) p.name = `${p.name} (new)`;
    });
    // the others in front of it
    const pickedSct = [
      ...sct.slice(1).map((data, i) => ({ name: sctNames[i + 1], data })),
      { name: sctNames[0], data: next },
    ];
    const pickedEse = [
      ...ese.slice(1).map((data, i) => ({ name: eseNames[i + 1], data })),
      { name: eseNames[0], data: nextEse },
    ];
    const last = pickedSct.length - 1;
    for (const listed of [sctNames, [EARLIER, ...sctNames.slice(1)]])
      expect(sctTakeOrder(ab, listed, pickedSct)[0]).toBe(last);
    for (const listed of [eseNames, [EARLIER, ...eseNames.slice(1)]])
      expect(eseTakeOrder(abe, listed, pickedEse)[0]).toBe(last);
    const renamed = <T>(l: { name: string; data: T }[]) =>
      l.map((f) => ({ ...f, name: `2613_${f.name}` }));
    expect(sctTakeOrder(ab, sctNames, renamed(pickedSct))[0]).toBe(last);
    expect(eseTakeOrder(abe, eseNames, renamed(pickedEse))[0]).toBe(last);
    // only the first package loaded, the others picked along with its next cycle: they are new and follow
    expect(sctTakeOrder(sct[0], [sctNames[0]], pickedSct)[0]).toBe(last);
    expect(eseTakeOrder(ese[0], [eseNames[0]], pickedEse)[0]).toBe(last);
    // …and the same when it was loaded before 7.15.0 and has no name: one entry to fill, and it is the one
    for (const listed of [[], [EARLIER], ["pasted text"]]) {
      expect(sctTakeOrder(sct[0], listed, pickedSct)[0]).toBe(last);
      expect(eseTakeOrder(ese[0], listed, pickedEse)[0]).toBe(last);
      expect(sctTakeOrder(sct[0], listed, renamed(pickedSct))[0]).toBe(last);
      expect(eseTakeOrder(ese[0], listed, renamed(pickedEse))[0]).toBe(last);
    }
    // …also when ONE position of it changed and nothing else
    const one = clone(ese[0]);
    one.positions[0].name = `${one.positions[0].name} (new)`;
    for (const picked of [
      [
        { name: eseNames[1], data: ese[1] },
        { name: eseNames[0], data: one },
      ],
      [
        { name: eseNames[0], data: one },
        { name: eseNames[1], data: ese[1] },
      ],
    ])
      expect(eseTakeOrder(ese[0], [eseNames[0]], picked).map((i) => picked[i].name)).toEqual(
        eseNames.slice(0, 2),
      );
  });
  it("inside a FIR after the merge = inside it in one of the files; no line lost, invented or repeated", () => {
    const { sct, ese } = load();
    const abe = combineEse(ese[0], ese.slice(1)).data;
    const pts: { lat: number; lon: number }[] = sct.flatMap((s) => s.airports);
    for (let lat = 41; lat <= 52; lat += 0.137)
      for (let lon = -12; lon <= 10; lon += 0.171) pts.push({ lat, lon });
    let checked = 0,
      wrong = 0,
      lost = 0,
      invented = 0,
      repeated = 0,
      levels = 0;
    const k = (s: number[]) => s.slice(0, 6).join(",");
    const ends = (s: number[]) => linesAt([s], s[4])[0];
    for (const fir of Object.keys(abe.firBounds)) {
      const got = abe.firBounds[fir];
      const each = ese.map((e) => e.firBounds[fir] || []);
      for (const p of pts) {
        checked++;
        if (insideFir(p, got) !== each.some((s) => insideFir(p, s))) wrong++;
      }
      // every line of every file is there, at every level it has in its file
      const byEnds = new Map<string, number[][]>();
      for (const sg of got) byEnds.set(ends(sg), [...(byEnds.get(ends(sg)) || []), sg]);
      for (const sg of each.flat())
        if (!(byEnds.get(ends(sg)) || []).some((o) => o[4] <= sg[4] && sg[5] <= o[5])) lost++;
      // a stored line is a line of one of the files (a first-file line may have a wider band)
      const src = new Set(each.flat().map(k));
      for (const sg of got.slice(each[0].length)) if (!src.has(k(sg))) invented++;
      for (const ft of [0, 6000, 12000, 19500, 24500, 30000, 36000, 46000, 66000])
        if (JSON.stringify(linesAt(got, ft)) !== JSON.stringify(linesAt(each.flat(), ft))) levels++;
      // …and nothing the first file's outline already is was stored again
      const first = each[0];
      const loaded = new Map<string, number[][]>();
      for (const sg of first) loaded.set(ends(sg), [...(loaded.get(ends(sg)) || []), sg]);
      for (const sg of got.slice(first.length))
        if ((loaded.get(ends(sg)) || []).some((o) => o[4] <= sg[5] && sg[4] <= o[5])) repeated++;
      // the first file's lines are there in place: same ends, a band that only widened
      first.forEach((sg, i) => {
        if (got[i].slice(0, 4).join() !== sg.slice(0, 4).join()) invented++;
        if (!(got[i][4] <= sg[4] && sg[5] <= got[i][5])) lost++;
      });
    }
    expect(checked).toBeGreaterThan(10000);
    expect({ wrong, lost, invented, repeated, levels }).toEqual({
      wrong: 0,
      lost: 0,
      invented: 0,
      repeated: 0,
      levels: 0,
    });
  });
});
