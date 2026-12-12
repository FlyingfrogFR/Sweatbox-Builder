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
  sctTake,
  eseTake,
  partList,
  loadedList,
  metaFor,
  sctLengths,
  eseLengths,
  sctChanged,
  eseChanged,
  EARLIER,
  ESE_GEN,
  LOADED_SHARE,
  SAME_PLACE_NM,
  type EseData,
  type SctData,
  type Take,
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

// ---------- a deck in miniature ----------
// The load steps of NavdataSection (readNav → planNav → applyNav) over the
// pure functions: the order taken, the data, the file list and the parts.
// (The deck offers MERGE when some list of EITHER kind would grow, and then
// merges each kind: a merge of one kind that adds nothing, as some below, is
// what a .sct and its .ese picked together make.)
interface Kept {
  data: any;
  files?: unknown;
  parts?: unknown;
}
const KINDS = {
  sct: {
    take: sctTake as (...a: any[]) => Take,
    combine: combineSct as (...a: any[]) => { data: any; from: number[][] },
    none: emptySct as () => any,
    lens: (d: any) => [d.waypoints.length, d.airports.length, d.runways.length],
  },
  ese: {
    take: eseTake as (...a: any[]) => Take,
    combine: combineEse as (...a: any[]) => { data: any; from: number[][] },
    none: emptyEse as () => any,
    lens: (d: any) => [d.positions.length, d.stars.length],
  },
};
type Kind = keyof typeof KINDS;
function step(kind: Kind, was: Kept | null, picked: [string, any][], mode: "merge" | "replace") {
  const k = KINDS[kind];
  const files = picked.map(([name, data]) => ({ name, data }));
  const t: Take = was
    ? k.take(was.data, was.files, was.parts, files)
    : { order: files.map((_, i) => i), stands: files.map(() => -1) };
  const taken = t.order.map((i) => files[i]);
  const keep = mode === "merge" && !!was;
  const plan = k.combine(
    keep ? was!.data : k.none(),
    taken.map((f) => f.data),
  );
  const names = taken.map((f) => f.name);
  return {
    taken: names,
    stands: t.stands,
    data: plan.data,
    files: fileList(was?.files, names, keep, t.stands),
    parts: partList(
      was?.parts,
      was?.files,
      k.lens(was ? was.data : k.none()),
      names,
      plan.from,
      keep,
      t.stands,
    ),
  };
}
/** Loaded one after the other: the first replaces, the others are merged. */
const history = (kind: Kind, loads: [string, any][]) =>
  loads.reduce<Kept | null>(
    (was, f, i) => step(kind, was, [f], i ? "merge" : "replace"),
    null,
  ) as ReturnType<typeof step>;
const perms = (l: number[]): number[][] =>
  l.length < 2
    ? [l]
    : l.flatMap((x, i) => perms([...l.slice(0, i), ...l.slice(i + 1)]).map((p) => [x, ...p]));

describe("the order a batch is taken in — by the loaded file list, and by what each file brought", () => {
  const wp = (name: string, lat: number, lon: number) => ({ name, lat, lon, type: "FIXES" });
  const fixes = (...waypoints: any[]): SctData => ({ ...emptySct(), waypoints });
  // three packages that reuse each other's point names; loaded P, then Q, then R
  const P = fixes(wp("CF27", 48, 2), wp("CF09", 48.1, 2), wp("PONLY", 48.5, 2), wp("SHARE", 49, 3));
  const Q = fixes(
    wp("CF27", 44, 0),
    wp("CF09", 44.1, 0),
    wp("FI09", 44.2, 0),
    wp("QONLY", 44.5, 0),
    wp("SHARE", 49, 3),
  );
  const R = fixes(
    wp("CF27", 51, 5),
    wp("CF09", 51.1, 5),
    wp("FI09", 51.2, 5),
    wp("RONLY", 51.5, 5),
  );
  const p: [string, SctData] = ["P.sct", P];
  const q: [string, SctData] = ["Q.sct", Q];
  const r: [string, SctData] = ["R.sct", R];
  const pqr = history("sct", [p, q, r]);
  /** Every fix of it somewhere else: no entry of it is as loaded, every name is. */
  const moved = (d: SctData): SctData =>
    fixes(...d.waypoints.map((w) => ({ ...w, lat: w.lat + 0.3 })));
  const a: [string, EseData] = ["A.ese", A_ESE()];
  const b: [string, EseData] = ["B.ese", B_ESE()];

  it("the deck keeps, with the names, where each load's entries start", () => {
    expect(pqr.data).toEqual(combineSct(emptySct(), [P, Q, R]).data);
    expect(pqr.files).toEqual(["P.sct", "Q.sct", "R.sct"]);
    // P's four fixes; Q added FI09 and QONLY; R added RONLY
    expect(pqr.parts).toEqual([
      ["P.sct", 0, 0, 0],
      ["Q.sct", 4, 0, 0],
      ["R.sct", 6, 0, 0],
    ]);
    // loaded as one batch: the same
    const batch = step("sct", null, [p, q, r], "replace");
    expect([batch.data, batch.files, batch.parts]).toEqual([pqr.data, pqr.files, pqr.parts]);
    // a REPLACE starts afresh
    const again = step("sct", pqr, [q], "replace");
    expect([again.files, again.parts]).toEqual([["Q.sct"], [["Q.sct", 0, 0, 0]]]);
    // airports and runways have their own starts
    const apt = parseSectorFile(
      sctText({ airports: [["LFAA", 48, 2]], runways: [rwy("LFAA", "09", "27")] }),
    );
    expect(step("sct", pqr, [["X.sct", apt]], "merge").parts.slice(-1)).toEqual([
      ["X.sct", 7, 0, 0],
    ]);
    expect(history("sct", [["X.sct", apt], p]).parts).toEqual([
      ["X.sct", 0, 0, 0],
      ["P.sct", 0, 1, 1],
    ]);
    // ESE data: positions and STARs (A has two of each)
    expect(history("ese", [a, b]).parts).toEqual([
      ["A.ese", 0, 0],
      ["B.ese", 2, 2],
    ]);
  });
  it("data from before the starts were kept: one file is all of it, of several nothing is known", () => {
    // 7.14 stored the lists and no name: earlier data, one stretch
    const m = step("sct", { data: P }, [q], "merge");
    expect(m.files).toEqual([EARLIER, "Q.sct"]);
    expect(m.parts).toEqual([
      [EARLIER, 0, 0, 0],
      ["Q.sct", 4, 0, 0],
    ]);
    // one name and no starts: the same, under that name
    expect(step("sct", { data: P, files: ["P.sct"] }, [q], "merge").parts).toEqual([
      ["P.sct", 0, 0, 0],
      ["Q.sct", 4, 0, 0],
    ]);
    // several names and no starts: only the new one is known
    const pq = combineSct(emptySct(), [P, Q]).data;
    expect(step("sct", { data: pq, files: ["P.sct", "Q.sct"] }, [r], "merge").parts).toEqual([
      ["R.sct", 6, 0, 0],
    ]);
  });
  it("starts that cannot be gone by are not gone by", () => {
    const pq = history("sct", [
      ["P_old.sct", P],
      ["Q_old.sct", Q],
    ]);
    const picked: [string, SctData][] = [q, p];
    // as kept: each file stands for the entry whose stretch it holds
    const good = step("sct", pq, picked, "replace");
    expect([good.taken, good.stands]).toEqual([
      ["P.sct", "Q.sct"],
      [0, 1],
    ]);
    for (const parts of [
      [["X.sct", 0, 0, 0]], // a name the list does not have
      [
        ["P_old.sct", 0, 0, 0],
        ["Q_old.sct", 99, 0, 0], // beyond the list
      ],
      [
        ["P_old.sct", 4, 0, 0],
        ["Q_old.sct", 0, 0, 0], // going back
      ],
      [["P_old.sct", 0, 0]], // a start missing
      [["P_old.sct", 0, 0, 0, 0]], // one too many
      [
        ["P_old.sct", 0, 0, 0, 9],
        ["Q_old.sct", 4, 0, 0, 9], // (the right starts, and one too many in each)
      ],
      [["P_old.sct", 0.5, 0, 0]],
      [["P_old.sct", "0", 0, 0]],
      [["P_old.sct", -1, 0, 0]],
      [[7, 0, 0, 0]],
      ["P_old.sct"],
      "nonsense",
      {},
      [],
      null,
      undefined,
    ]) {
      // two names: nothing is known, nobody stands for anything, the files are new — as picked
      const none = step("sct", { ...pq, parts }, picked, "replace");
      expect([none.taken, none.stands]).toEqual([
        ["Q.sct", "P.sct"],
        [-1, -1],
      ]);
      // one name: all of the data is its stretch
      const one = step("sct", { data: P, files: ["P_old.sct"], parts }, picked, "replace");
      expect([one.taken, one.stands]).toEqual([
        ["P.sct", "Q.sct"],
        [0, -1],
      ]);
    }
  });
  it("files the loaded list names are taken in its order, however they are picked", () => {
    for (const o of perms([0, 1, 2])) {
      const t = step(
        "sct",
        pqr,
        o.map((i) => [p, q, r][i]),
        "replace",
      );
      expect(t.taken).toEqual(["P.sct", "Q.sct", "R.sct"]);
      expect(t.stands).toEqual([-1, -1, -1]);
      expect(t.data).toEqual(pqr.data);
    }
    // …whatever the list says, even against what the starts show: it is what was done
    expect(
      step("sct", { ...pqr, files: ["R.sct", "P.sct", "Q.sct"] }, [p, q, r], "replace").taken,
    ).toEqual(["R.sct", "P.sct", "Q.sct"]);
    // two of the three
    expect(step("sct", pqr, [r, p], "replace").taken).toEqual(["P.sct", "R.sct"]);
  });
  it("a newer cycle keeps its package's place by its name, whatever it holds", () => {
    const other = fixes(wp("N1", 1, 1), wp("N2", 2, 2), wp("N3", 3, 3));
    expect(step("sct", pqr, [r, q, ["P.sct", other]], "replace").taken).toEqual([
      "P.sct",
      "Q.sct",
      "R.sct",
    ]);
  });
  it("a file under another name stands for the entry whose stretch it holds", () => {
    const old = history("sct", [
      ["P_2612.sct", P],
      ["Q_2612.sct", Q],
      ["R_2612.sct", R],
    ]);
    const next: [string, SctData][] = [
      ["P_2613.sct", P],
      ["Q_2613.sct", Q],
      ["R_2613.sct", R],
    ];
    for (const o of perms([0, 1, 2])) {
      const t = step(
        "sct",
        old,
        o.map((i) => next[i]),
        "replace",
      );
      expect(t.taken).toEqual(["P_2613.sct", "Q_2613.sct", "R_2613.sct"]);
      expect(t.stands).toEqual([0, 1, 2]);
      // …and the REPLACE is the loaded data again
      expect(t.data).toEqual(old.data);
    }
    // one of them left out: the others at the places of their own entries
    expect(step("sct", old, [next[2], next[1]], "replace").stands).toEqual([1, 2]);
    expect(step("sct", old, [next[2], next[0]], "replace").taken).toEqual([
      "P_2613.sct",
      "R_2613.sct",
    ]);
    // a next cycle that moved every fix: no entry of it is loaded, every name is
    const t = step("sct", old, [next[2], next[1], ["P_2613.sct", moved(P)]], "replace");
    expect([t.taken[0], t.stands]).toEqual(["P_2613.sct", [0, 1, 2]]);
  });
  it('"earlier data": the picked file that holds it takes its place', () => {
    // 7.14 had P; 7.15.0 merged Q
    const m = step("sct", { data: P }, [q], "merge");
    for (const picked of [
      [q, p],
      [p, q],
    ]) {
      const t = step("sct", m, picked, "replace");
      expect([t.taken, t.stands]).toEqual([
        ["P.sct", "Q.sct"],
        [0, -1],
      ]);
      expect(t.data).toEqual(m.data);
    }
    // its next cycle as well
    expect(step("sct", m, [q, ["P.sct", moved(P)]], "replace").taken).toEqual(["P.sct", "Q.sct"]);
    // data with no list at all is the same case
    expect(step("sct", { data: P }, [q, p], "replace").taken).toEqual(["P.sct", "Q.sct"]);
    expect(step("sct", { data: P, files: [] }, [q, p], "replace").taken).toEqual([
      "P.sct",
      "Q.sct",
    ]);
    // when it is not picked, nobody takes its place: R holds half of what it brought
    const t = step("sct", m, [r, q], "replace");
    expect([t.taken, t.stands]).toEqual([
      ["Q.sct", "R.sct"],
      [-1, -1],
    ]);
  });
  it("a MERGE writes the name of a file that stands for an entry beside that entry", () => {
    // 7.14 had a package of ten fixes; 7.15.0 merged a second one that places ST0 elsewhere
    const stock = Array.from({ length: 10 }, (_, i) => wp(`ST${i}`, 48, i / 10));
    const second = fixes(wp("ST0", 44, 0), wp("SECND", 44, 1));
    const s: [string, SctData] = ["S.sct", second];
    const m = step("sct", { data: fixes(...stock) }, [s], "merge");
    expect([m.files, m.parts]).toEqual([
      [EARLIER, "S.sct"],
      [
        [EARLIER, 0, 0, 0],
        ["S.sct", 10, 0, 0],
      ],
    ]);
    // the first package's next cycle (one fix more), merged on its own or along with the second
    const f: [string, SctData] = ["F.sct", fixes(...stock, wp("NEWWW", 40, 1))];
    for (const picked of [[f], [s, f], [f, s]]) {
      const n = step("sct", m, picked, "merge");
      expect(n.taken[0]).toBe("F.sct");
      expect(n.stands[0]).toBe(0);
      // not at the end: the list stays in the order of the packages
      expect(n.files).toEqual([EARLIER, "F.sct", "S.sct"]);
      // …and what it brought is kept as the earlier data's, not as an entry of its own
      expect(n.parts.slice(-picked.length)[0]).toEqual([EARLIER, 11, 0, 0]);
      expect(n.data.waypoints.map((w: any) => w.name).slice(-2)).toEqual(["SECND", "NEWWW"]);
      // so the refresh by REPLACE takes the first package first, and ST0 stays where it is loaded
      for (const again of [
        [s, f],
        [f, s],
      ]) {
        const t = step("sct", n, again, "replace");
        expect(t.taken).toEqual(["F.sct", "S.sct"]);
        expect(t.files).toEqual(["F.sct", "S.sct"]);
        expect([...sctChanged(n.data, t.data).fixes]).toEqual([]);
        expect(t.data.waypoints.find((w: any) => w.name === "ST0").lat).toBe(48);
      }
    }
    // a file that stands for nothing goes to the end, as before
    expect(step("sct", m, [["N.sct", fixes(wp("NEWER", 1, 1))]], "merge").files).toEqual([
      EARLIER,
      "S.sct",
      "N.sct",
    ]);
    // two packages come back under new names in one MERGE: each beside its own entry
    const old = history("sct", [
      ["P_2612.sct", P],
      ["Q_2612.sct", Q],
    ]);
    const both = step(
      "sct",
      old,
      [
        ["Q_2613.sct", Q],
        ["P_2613.sct", P],
      ],
      "merge",
    );
    expect(both.files).toEqual(["P_2612.sct", "P_2613.sct", "Q_2612.sct", "Q_2613.sct"]);
    expect(both.data).toEqual(old.data);
  });
  it("to stand for an entry a file holds nearly all of what it brought, and nearly all of its own names are loaded", () => {
    expect(LOADED_SHARE).toBe(0.9);
    const stock = Array.from({ length: 10 }, (_, i) => wp(`ST${i}`, 48, i / 10));
    const s: [string, SctData] = ["S.sct", fixes(wp("ST0", 44, 0), wp("SECND", 44, 1))];
    const m = step("sct", { data: fixes(...stock) }, [s], "merge");
    const first = (d: SctData) => step("sct", m, [s, ["F.sct", d]], "replace").taken[0];
    // nine of the ten names it brought
    expect(first(fixes(...stock.slice(0, 9)))).toBe("F.sct");
    // eight of the ten: a file that happens to share names — new, it follows
    expect(first(fixes(...stock.slice(0, 8)))).toBe("S.sct");
    // all ten and one new name: ten of its eleven names are loaded
    expect(first(fixes(...stock, wp("NEWWW", 40, 1)))).toBe("F.sct");
    // nine of the ten and one new name: nine tenths both ways, just enough
    expect(first(fixes(...stock.slice(0, 9), wp("NEWWW", 40, 1)))).toBe("F.sct");
    // all ten and two new: ten of twelve
    expect(first(fixes(...stock, wp("NEWWW", 40, 1), wp("NEWER", 41, 1)))).toBe("S.sct");
    // a neighbour's file that holds the ten and as much again of its own
    expect(
      first(fixes(...stock, ...Array.from({ length: 10 }, (_, i) => wp(`OWN${i}`, 30, i)))),
    ).toBe("S.sct");
    // a file none of whose names is loaded; a file with nothing in it
    expect(first(parseSectorFile(sctText({ runways: [rwy("LFAA", "09", "27")] })))).toBe("S.sct");
    expect(first(emptySct())).toBe("S.sct");
  });
  it("one file for an entry and one entry for a file — the best fit overall", () => {
    // two copies of one package for the one entry: names say nothing between them, entries do
    for (const picked of [
      [
        ["new.sct", moved(P)],
        ["old.sct", P],
      ],
      [
        ["old.sct", P],
        ["new.sct", moved(P)],
      ],
    ] as [string, SctData][][]) {
      const t = step("sct", { data: P }, picked, "replace");
      expect([t.taken, t.stands]).toEqual([
        ["old.sct", "new.sct"],
        [0, -1],
      ]);
    }
    // …and two that are the same to the letter: the one picked first
    expect(
      step(
        "sct",
        { data: P },
        [
          ["b.sct", P],
          ["a.sct", P],
        ],
        "replace",
      ).taken,
    ).toEqual(["b.sct", "a.sct"]);
    // a small package loaded first, a big one that holds all its names second: each stands
    // for its own entry (three of the big one's five names came after the small one's stretch)
    const small = fixes(wp("SA", 40, 1), wp("SB", 40, 2));
    const big = fixes(
      wp("SA", 50, 1),
      wp("SB", 40, 2),
      wp("SC", 50, 3),
      wp("SD", 50, 4),
      wp("SE", 50, 5),
    );
    const old = history("sct", [
      ["small_old.sct", small],
      ["big_old.sct", big],
    ]);
    for (const picked of [
      [
        ["big.sct", big],
        ["small.sct", small],
      ],
      [
        ["small.sct", small],
        ["big.sct", big],
      ],
    ] as [string, SctData][][]) {
      const t = step("sct", old, picked, "replace");
      expect([t.taken, t.stands]).toEqual([
        ["small.sct", "big.sct"],
        [0, 1],
      ]);
      expect(t.data).toEqual(old.data);
    }
    // the big one alone: its own entry, not the earlier one whose names it also holds
    expect(step("sct", old, [["big.sct", big]], "replace").stands).toEqual([1]);
    // …also when it holds the small one's entries to the letter
    const whole = fixes(...small.waypoints, wp("SC", 50, 3), wp("SD", 50, 4));
    const twice = history("sct", [
      ["small_old.sct", small],
      ["whole_old.sct", whole],
    ]);
    expect(step("sct", twice, [["whole.sct", whole]], "replace").stands).toEqual([1]);
  });
  it("a package merged again is still not stood for by a bigger file that holds it and much else", () => {
    // ten fixes, then a package that holds those ten and twenty of its own
    const small = fixes(...Array.from({ length: 10 }, (_, i) => wp(`SM${i}`, 40, i)));
    const big = fixes(
      ...small.waypoints,
      ...Array.from({ length: 20 }, (_, i) => wp(`BG${i}`, 50, i)),
    );
    const old = history("sct", [
      ["small_old.sct", small],
      ["big_old.sct", big],
    ]);
    // the big one a cycle on: one of its own twenty fixes gone — it holds all the small
    // one brought and 19 of the 20 it brought itself
    const next: [string, SctData] = ["big.sct", fixes(...big.waypoints.slice(0, -1))];
    expect(step("sct", old, [next], "replace").stands).toEqual([1]);
    // the small one merged again — under its name, a new one, unchanged or with a fix more:
    // its entry's last stretch now comes after the big one's, so the big one's names were all
    // there by then; they are not the small one's own all the same (with the fix more, the
    // small entry also lacks a name: that case holds by names held too)
    for (const again of [
      ["small_old.sct", small],
      ["small_copy.sct", small],
      ["small_2613.sct", fixes(...small.waypoints, wp("SMNEW", 41, 1))],
    ] as [string, SctData][]) {
      const m = step("sct", old, [again], "merge");
      expect(m.stands).toEqual(again[0] === "small_old.sct" ? [-1] : [0]);
      // (a copy under another name is named beside the small one's entry: the big one's moves on)
      expect(step("sct", m, [next], "replace").stands).toEqual([m.files.indexOf("big_old.sct")]);
    }
    // three packages: C, Q, then P that holds all of C. C's next copy merged on its own; a
    // cycle on, P (C's new fixes in, three of its own gone) and Q under new names: Q, then P
    const own = (p: string, lat: number, n: number) =>
      Array.from({ length: n }, (_, i) => wp(`${p}${String(i).padStart(3, "0")}`, lat, i / 100));
    const C = fixes(...own("CC", 40, 300));
    const Q = fixes(...own("QQ", 44, 300), ...own("DQ", 44, 10));
    const P = fixes(...C.waypoints, ...own("PP", 50, 300), ...own("DQ", 50, 10));
    const cNew = own("CN", 41, 3);
    const three = history("sct", [
      ["C_2612.sct", C],
      ["Q_2612.sct", Q],
      ["P_2612.sct", P],
    ]);
    const m = step("sct", three, [["C_2613.sct", fixes(...C.waypoints, ...cNew)]], "merge");
    expect([m.stands, m.files]).toEqual([
      [0],
      ["C_2612.sct", "C_2613.sct", "Q_2612.sct", "P_2612.sct"],
    ]);
    expect(m.parts).toEqual([
      ["C_2612.sct", 0, 0, 0],
      ["Q_2612.sct", 300, 0, 0],
      ["P_2612.sct", 610, 0, 0],
      ["C_2612.sct", 910, 0, 0],
    ]);
    const P2 = fixes(...C.waypoints, ...cNew, ...own("PP", 50, 297), ...own("DQ", 50, 10));
    for (const picked of [
      [
        ["P_2614.sct", P2],
        ["Q_2614.sct", Q],
      ],
      [
        ["Q_2614.sct", Q],
        ["P_2614.sct", P2],
      ],
    ] as [string, SctData][][]) {
      const t = step("sct", m, picked, "replace");
      expect([t.taken, t.stands]).toEqual([
        ["Q_2614.sct", "P_2614.sct"],
        [2, 3],
      ]);
      expect(t.data.waypoints.find((w: any) => w.name === "DQ000").lat).toBe(44);
    }
  });
  it("an entry's own names: nine tenths of the file's, by the end of its first stretch or new in a later one, loaded", () => {
    const own = (p: string, lat: number, n: number) =>
      Array.from({ length: n }, (_, i) => wp(`${p}${String(i).padStart(3, "0")}`, lat, i / 100));
    // A package that holds a smaller one and as many names of its own, the smaller one merged
    // again: the bigger one's next copy (one of its own gone) has only half its names in the
    // lists by the end of the smaller one's first stretch — not the smaller one's own
    const small = fixes(...own("SM", 40, 20));
    let h = history("sct", [
      ["small.sct", small],
      ["big.sct", fixes(...small.waypoints, ...own("BG", 50, 20))],
    ]);
    h = step("sct", h, [["small.sct", small]], "merge");
    const half = fixes(...small.waypoints, ...own("BG", 50, 19));
    expect(step("sct", h, [["big_2613.sct", half]], "replace").stands).toEqual([1]);
    // names the lists do not hold are no entry's own: with 8 new names beside the smaller
    // package (100 names) and 12 of the bigger one's 13, five sixths are the smaller one's
    const hundred = fixes(...own("SM", 40, 100));
    h = history("sct", [
      ["small.sct", hundred],
      ["big.sct", fixes(...hundred.waypoints, ...own("BG", 50, 13))],
    ]);
    h = step("sct", h, [["small.sct", hundred]], "merge");
    const grown = fixes(...hundred.waypoints, ...own("BG", 50, 12), ...own("NW", 30, 8));
    expect(step("sct", h, [["big_2613.sct", grown]], "replace").stands).toEqual([1]);
    // what an entry's later stretch brought is its own too: a package (300 names) merged again
    // with 20 new ones; its next copy also takes in a small neighbour's 15 names. By the end of
    // its first stretch only 300 of the 335 were there — the 20 came in its later stretch
    const C = fixes(...own("CC", 40, 300));
    const D = fixes(...own("DD", 45, 15));
    const cNew = own("CN", 41, 20);
    h = history("sct", [
      ["C.sct", C],
      ["D.sct", D],
    ]);
    h = step("sct", h, [["C.sct", fixes(...C.waypoints, ...cNew)]], "merge");
    const both = fixes(...C.waypoints, ...cNew, ...D.waypoints);
    expect(step("sct", h, [["C_2613.sct", both]], "replace").stands).toEqual([0]);
    // …and a later stretch ends where the next one starts: a small package merged again with
    // one fix more, then a bigger one that holds it and 20 of its own, then the small one again
    // (it brings nothing). The bigger one's next copy is not the small one's
    const ten = fixes(...own("SM", 40, 10));
    const smNew = wp("SMNEW", 41, 1);
    h = history("sct", [["small.sct", ten]]);
    h = step("sct", h, [["small.sct", fixes(...ten.waypoints, smNew)]], "merge");
    h = step("sct", h, [["big.sct", fixes(...ten.waypoints, ...own("BG", 50, 20))]], "merge");
    h = step("sct", h, [["small.sct", ten]], "merge");
    const next = fixes(...ten.waypoints, smNew, ...own("BG", 50, 19));
    expect(step("sct", h, [["big_2613.sct", next]], "replace").stands).toEqual([1]);
  });
  it("a file that brought nothing is stood for by none; the best fit adds up the names held over every pair", () => {
    // P, then X (three of P's fixes: it brings nothing), then Q (and P0 elsewhere)
    const P = fixes(...Array.from({ length: 10 }, (_, i) => wp(`P${i}`, 48, i)));
    const X = fixes(...P.waypoints.slice(0, 3));
    const Q = fixes(...Array.from({ length: 10 }, (_, i) => wp(`Q${i}`, 44, i)), wp("P0", 44, 0));
    const h = history("sct", [
      ["P.sct", P],
      ["X.sct", X],
      ["Q.sct", Q],
    ]);
    // a renamed copy of X is new: merged, it is named last, not beside X
    const m = step("sct", h, [["X_copy.sct", X]], "merge");
    expect([m.stands, m.files]).toEqual([[-1], ["P.sct", "X.sct", "Q.sct", "X_copy.sct"]]);
    // …and a REPLACE takes it after Q: Q's P0 wins
    const r = step(
      "sct",
      h,
      [
        ["Q.sct", Q],
        ["X_copy.sct", X],
      ],
      "replace",
    );
    expect(r.taken).toEqual(["Q.sct", "X_copy.sct"]);
    expect(r.data.waypoints.find((w: any) => w.name === "P0").lat).toBe(44);
    // two files that each fit both entries: the pairing that holds most over both wins — B
    // for E0 (92 of 100) and A for E1 (10 of 10), not A for E0 (95) and B for E1 (9)
    const own = (p: string, lat: number, n: number) =>
      Array.from({ length: n }, (_, i) => wp(`${p}${String(i).padStart(3, "0")}`, lat, i / 100));
    const E0 = fixes(...own("EA", 40, 100));
    const E1 = fixes(...own("EB", 45, 10));
    const he = history("sct", [
      ["E0.sct", E0],
      ["E1.sct", E1],
    ]);
    const A = fixes(...E0.waypoints.slice(0, 95), ...E1.waypoints);
    const B = fixes(...E0.waypoints.slice(0, 92), ...E1.waypoints.slice(0, 9));
    const u = step(
      "sct",
      he,
      [
        ["A.sct", A],
        ["B.sct", B],
      ],
      "replace",
    );
    expect(u.taken).toEqual(["B.sct", "A.sct"]);
  });
  it("names decide before entries, entries before the file's own names; equal fits: the later entry, then the file picked first", () => {
    const stock = Array.from({ length: 10 }, (_, i) => wp(`ST${i}`, 48, i / 10));
    const ten = { data: fixes(...stock) };
    const at = (t: ReturnType<typeof step>, n: string) =>
      t.data.waypoints.find((w: any) => w.name === n).lat;
    // entries before own names: B has the ten names, one fix moved (all its names loaded);
    // A has the ten to the letter and one new name
    let t = step(
      "sct",
      ten,
      [
        ["B.sct", fixes(wp("ST0", 44, 0), ...stock.slice(1))],
        ["A.sct", fixes(...stock, wp("NEWWW", 40, 1))],
      ],
      "replace",
    );
    expect([t.taken, at(t, "ST0")]).toEqual([["A.sct", "B.sct"], 48]);
    // names before entries: B has nine of the ten to the letter; A has all ten names, every fix moved
    t = step(
      "sct",
      ten,
      [
        ["B.sct", fixes(...stock.slice(0, 9))],
        ["A.sct", moved(fixes(...stock))],
      ],
      "replace",
    );
    expect([t.taken, at(t, "ST0")]).toEqual([["A.sct", "B.sct"], 48.3]);
    // a file the list names stands for nothing else: P.sct (merged with one fix more, so the
    // list reads earlier data + P.sct) keeps its place, and the copy stands for the earlier data
    const m = step("sct", ten, [["P.sct", fixes(...stock, wp("NEWWW", 40, 1))]], "merge");
    expect(m.files).toEqual([EARLIER, "P.sct"]);
    t = step(
      "sct",
      m,
      [
        ["P.sct", fixes(...stock, wp("NEWWW", 40, 1))],
        ["copy.sct", moved(fixes(...stock))],
      ],
      "replace",
    );
    expect([t.taken, t.stands, at(t, "ST0")]).toEqual([["copy.sct", "P.sct"], [0, -1], 48.3]);
    // equal fits, two entries: a package of ten positions and ten STARs, then a file that
    // brought one of those positions on another frequency and one of those STARs with other
    // points (two names of twenty: no copy of the package). A file that holds both loads to
    // the letter fits either entry alike — it stands for the later one
    const FIX10 = [
      "ALPHA",
      "BRAVO",
      "CHARL",
      "DELTA",
      "ECHOO",
      "FRANK",
      "GOLFF",
      "HOTEL",
      "INDIA",
      "JULIE",
    ];
    const ten10 = {
      positions: FIX10.map((_, i) => position(`LF${i}A_TWR`, "118.100")),
      stars: FIX10.map((f) => star("LFAA", "09", `${f}1A`, `${f} LOCAL`)),
    };
    const extra = {
      positions: [position("LF0A_TWR", "118.105")],
      stars: [star("LFAA", "09", "ALPHA1A", "ALPHA OTHER")],
    };
    const one = parseESE(eseText(ten10)) as EseData;
    const two = parseESE(eseText(extra)) as EseData;
    const both = parseESE(
      eseText({
        positions: [...ten10.positions, ...extra.positions],
        stars: [...ten10.stars, ...extra.stars],
      }),
    ) as EseData;
    expect([one.stars.length, two.stars.length, both.positions.length, both.stars.length]).toEqual([
      10, 1, 11, 11,
    ]);
    const twoLoads = history("ese", [
      ["x_old.ese", one],
      ["y_old.ese", two],
    ]);
    expect([twoLoads.files, twoLoads.parts]).toEqual([
      ["x_old.ese", "y_old.ese"],
      [
        ["x_old.ese", 0, 0],
        ["y_old.ese", 10, 10],
      ],
    ]);
    expect(step("ese", twoLoads, [["W.ese", both]], "replace").stands).toEqual([1]);
    // equal fits, one entry: thirteen copies of the earlier data, every one elsewhere — the first picked
    const P10 = fixes(...stock);
    const copies = Array.from({ length: 13 }, (_, i): [string, SctData] => [
      `c${i}.sct`,
      fixes(...P10.waypoints.map((w) => ({ ...w, lat: w.lat + 1 + i }))),
    ]);
    for (const n of [2, 13]) {
      t = step("sct", ten, copies.slice(0, n), "replace");
      expect(t.taken).toEqual(copies.slice(0, n).map(([name]) => name));
      expect(t.stands).toEqual([0, ...copies.slice(1, n).map(() => -1)]);
      expect(at(t, "ST0")).toBe(49);
    }
  });
  it("a newer copy merged on its own is no entry of its own: its package stays one entry", () => {
    // two packages of twenty fixes each and five procedure points both place — elsewhere
    const own = (p: string, lat: number) =>
      Array.from({ length: 20 }, (_, i) => wp(`${p}${String(i).padStart(2, "0")}`, lat, i / 10));
    const shared = (lat: number) => Array.from({ length: 5 }, (_, i) => wp(`CF0${i}`, lat, i));
    const PP = fixes(...own("PA", 48), ...shared(48));
    const QQ = fixes(...own("QA", 44), ...shared(44));
    const RR = fixes(...own("RA", 51), ...shared(51));
    const NF = wp("NEWFX", 46, 1);
    const NG = wp("NEWGX", 46, 2);
    const plus = (d: SctData, ...w: any[]) => fixes(...d.waypoints, ...w);
    const cf = (t: ReturnType<typeof step>) =>
      t.data.waypoints.filter((w: any) => /^CF0/.test(w.name)).map((w: any) => w.lat);
    const old = step(
      "sct",
      null,
      [
        ["P_2612.sct", PP],
        ["Q_2612.sct", QQ],
      ],
      "replace",
    );
    expect(cf(old)).toEqual([48, 48, 48, 48, 48]);
    // the SECOND package's next copy (one fix more), under a new name, merged on its own
    const m = step("sct", old, [["Q_2613.sct", plus(QQ, NF)]], "merge");
    expect([m.stands, m.files]).toEqual([[1], ["P_2612.sct", "Q_2612.sct", "Q_2613.sct"]]);
    // what it brought — one fix — is kept as Q_2612.sct's: alone it would be a stretch
    // the FIRST package's next file holds to the letter
    expect(m.parts).toEqual([
      ["P_2612.sct", 0, 0, 0],
      ["Q_2612.sct", 25, 0, 0],
      ["Q_2612.sct", 45, 0, 0],
    ]);
    const next: [string, SctData][] = [
      ["Q_2614.sct", plus(QQ, NF)],
      ["P_2614.sct", plus(PP, NF)],
    ];
    for (const picked of [next, [...next].reverse()]) {
      const t = step("sct", m, picked, "replace");
      expect([t.taken, t.stands]).toEqual([
        ["P_2614.sct", "Q_2614.sct"],
        [0, 1],
      ]);
      expect(cf(t)).toEqual([48, 48, 48, 48, 48]);
    }
    // the first package's next copy merged on its own after that: beside ITS entry, and the
    // refresh by the files last loaded, under those names, is in the order of the packages
    const m2 = step("sct", m, [next[1]], "merge");
    expect([m2.stands, m2.files]).toEqual([
      [0],
      ["P_2612.sct", "P_2614.sct", "Q_2612.sct", "Q_2613.sct"],
    ]);
    const t2 = step("sct", m2, [["Q_2613.sct", plus(QQ, NF)], next[1]], "replace");
    expect([t2.taken, cf(t2)]).toEqual([
      ["P_2614.sct", "Q_2613.sct"],
      [48, 48, 48, 48, 48],
    ]);
    // both merged in one cycle, only the second with the new fix; a cycle on the first has it too
    const m3 = step(
      "sct",
      old,
      [
        ["Q_2613.sct", plus(QQ, NF)],
        ["P_2613.sct", PP],
      ],
      "merge",
    );
    expect([m3.taken, m3.stands]).toEqual([
      ["P_2613.sct", "Q_2613.sct"],
      [0, 1],
    ]);
    for (const picked of [next, [...next].reverse()])
      expect(step("sct", m3, picked, "replace").taken).toEqual(["P_2614.sct", "Q_2614.sct"]);
    // three packages merged together for a cycle, each of the later two with a fix of its own
    // that the others have a cycle on: replaced then, they are taken as loaded
    const old3 = step(
      "sct",
      null,
      [
        ["P_2612.sct", PP],
        ["Q_2612.sct", QQ],
        ["R_2612.sct", RR],
      ],
      "replace",
    );
    const m4 = step(
      "sct",
      old3,
      [
        ["R_2613.sct", plus(RR, NG)],
        ["Q_2613.sct", plus(QQ, NF)],
        ["P_2613.sct", PP],
      ],
      "merge",
    );
    expect(m4.files).toEqual([
      "P_2612.sct",
      "P_2613.sct",
      "Q_2612.sct",
      "Q_2613.sct",
      "R_2612.sct",
      "R_2613.sct",
    ]);
    const three: [string, SctData][] = [
      ["P_2614.sct", plus(PP, NF, NG)],
      ["Q_2614.sct", plus(QQ, NF, NG)],
      ["R_2614.sct", plus(RR, NF, NG)],
    ];
    for (const o of perms([0, 1, 2])) {
      const t = step(
        "sct",
        m4,
        o.map((i) => three[i]),
        "replace",
      );
      expect([t.taken, t.stands]).toEqual([
        ["P_2614.sct", "Q_2614.sct", "R_2614.sct"],
        [0, 2, 4],
      ]);
      expect(cf(t)).toEqual([48, 48, 48, 48, 48]);
    }
  });
  it("a file merged again under a name the list has: its entries go to the entry that name belongs to", () => {
    // P.sct then Q.sct; P.sct again with four fixes more — the entry P.sct then has two stretches
    const more = [wp("N1", 1, 1), wp("N2", 2, 2), wp("N3", 3, 3), wp("N4", 4, 4)];
    const pq = history("sct", [p, q]);
    const again = step("sct", pq, [["P.sct", fixes(...P.waypoints, ...more)]], "merge");
    expect([again.files, again.parts]).toEqual([
      ["P.sct", "Q.sct"],
      [
        ["P.sct", 0, 0, 0],
        ["Q.sct", 4, 0, 0],
        ["P.sct", 6, 0, 0],
      ],
    ]);
    // …and a cycle on, under a new name, a file is known by both of them
    for (const picked of [
      [q, ["P_2613.sct", fixes(...P.waypoints, ...more)]],
      [["P_2613.sct", fixes(...P.waypoints, ...more)], q],
    ] as [string, SctData][][]) {
      const t = step("sct", again, picked, "replace");
      expect([t.taken, t.stands]).toEqual([
        ["P_2613.sct", "Q.sct"],
        [0, -1],
      ]);
      expect([...sctChanged(again.data, t.data).fixes]).toEqual([]);
    }
    // 7.14 had a package; Q.sct merged; the package's next copy merged as P.sct (named beside
    // the earlier data), and P.sct merged AGAIN a cycle on: by its name this time. That name
    // has no stretch of its own — what it brings is the earlier data's
    const stock = Array.from({ length: 20 }, (_, i) =>
      wp(`ST${String(i).padStart(2, "0")}`, 48, i),
    );
    const second = Array.from({ length: 20 }, (_, i) =>
      wp(`SE${String(i).padStart(2, "0")}`, 44, i),
    );
    const NF = wp("NEWFX", 46, 1);
    const NG = wp("NEWGX", 46, 2);
    const m0 = step("sct", { data: fixes(...stock) }, [["Q.sct", fixes(...second)]], "merge");
    const m1 = step("sct", m0, [["P.sct", fixes(...stock, NF)]], "merge");
    const m2 = step("sct", m1, [["P.sct", fixes(...stock, NF, NG)]], "merge");
    expect([m1.stands, m2.stands, m2.files]).toEqual([[0], [-1], [EARLIER, "P.sct", "Q.sct"]]);
    expect(m2.parts).toEqual([
      [EARLIER, 0, 0, 0],
      ["Q.sct", 20, 0, 0],
      [EARLIER, 40, 0, 0],
      [EARLIER, 41, 0, 0],
    ]);
    // so Q's next file, which has NEWGX too, stands for Q's entry and not for a stretch of one fix
    const t = step(
      "sct",
      m2,
      [
        ["Q_new.sct", fixes(...second, NG)],
        ["P_new.sct", fixes(...stock, NF, NG)],
      ],
      "replace",
    );
    expect([t.taken, t.stands]).toEqual([
      ["P_new.sct", "Q_new.sct"],
      [0, 2],
    ]);
  });
  it("of two files that hold a stretch to the letter, the one whose own names were all there by then stands for it", () => {
    // ten fixes, then a package of two; X holds the ten as loaded and one of the two elsewhere:
    // it fits the first entry as well as that entry's own file does, but for one name of eleven
    const stock = Array.from({ length: 10 }, (_, i) => wp(`ST${i}`, 48, i / 10));
    const G = fixes(wp("GA", 45, 1), wp("GB", 45, 2));
    const old = history("sct", [
      ["E_old.sct", fixes(...stock)],
      ["G_old.sct", G],
    ]);
    const three: [string, SctData][] = [
      ["X.sct", fixes(...stock, wp("GA", 50, 1))],
      ["E.sct", fixes(...stock)],
      ["G.sct", G],
    ];
    for (const o of perms([0, 1, 2])) {
      const t = step(
        "sct",
        old,
        o.map((i) => three[i]),
        "replace",
      );
      expect(t.taken).toEqual(["E.sct", "G.sct", "X.sct"]);
      expect(t.data).toEqual(old.data);
    }
  });
  it("a file stands for one entry only, and a named entry is nobody else's", () => {
    // twenty fixes, then a package of two. A holds both to the letter and so fits either
    // entry; B is the second package's next copy (one fix moved). Each gets an entry: A the first.
    const stock = Array.from({ length: 20 }, (_, i) =>
      wp(`ST${String(i).padStart(2, "0")}`, 48, i / 10),
    );
    const two = fixes(wp("NA", 45, 1), wp("NB", 45, 2));
    const old = history("sct", [
      ["F0_old.sct", fixes(...stock)],
      ["F1_old.sct", two],
    ]);
    const A: [string, SctData] = ["A.sct", fixes(...stock, ...two.waypoints)];
    const B: [string, SctData] = ["B.sct", fixes(wp("NA", 46, 1), wp("NB", 45, 2))];
    for (const picked of [
      [A, B],
      [B, A],
    ]) {
      const t = step("sct", old, picked, "replace");
      expect([t.taken, t.stands]).toEqual([
        ["A.sct", "B.sct"],
        [0, 1],
      ]);
    }
    // alone, A stands for the second entry: all its names were there by the end of that one
    expect(step("sct", old, [A], "replace").stands).toEqual([1]);
    // …and so it does among twelve moved copies of the second package (more look-alikes
    // than the search takes on: the fits are then taken best first, one entry per file)
    const dozen = Array.from({ length: 12 }, (_, i): [string, SctData] => [
      `m${i}.sct`,
      fixes(wp("NA", 60 + i, 1), wp("NB", 60 + i, 2)),
    ]);
    const crowd = step("sct", old, [...dozen, A], "replace");
    expect(crowd.taken).toEqual(["A.sct", ...dozen.map(([n]) => n)]);
    expect(crowd.stands).toEqual([1, ...dozen.map(() => -1)]);
    // a copy of a package picked along with the file the list names: the entry is the named file's
    const t = step("sct", pqr, [["copy.sct", moved(P)], p, q], "replace");
    expect([t.taken, t.stands]).toEqual([
      ["P.sct", "Q.sct", "copy.sct"],
      [-1, -1, -1],
    ]);
    // more look-alikes than anyone picks (the fits are then taken best first, one by one):
    // thirteen copies for the one entry, the last of them the loaded one to the letter
    const copies = Array.from({ length: 13 }, (_, i): [string, SctData] => [
      `c${i}.sct`,
      i === 12 ? P : moved(P),
    ]);
    const many = step("sct", { data: P }, copies, "replace");
    expect(many.taken).toEqual(["c12.sct", ...copies.slice(0, 12).map(([n]) => n)]);
    expect(many.stands).toEqual([0, ...copies.slice(0, 12).map(() => -1)]);
  });
  it("named files and files that stand for an entry: each at the place of its entry", () => {
    const E = fixes(wp("EA", 40, 1), wp("EB", 40, 2), wp("EC", 40, 3));
    const e: [string, SctData] = ["E.sct", E];
    // the lists were built E, P, Q — and the list says Q before P: it is what was done
    const epq = history("sct", [["E_old.sct", E], p, q]);
    for (const o of perms([0, 1, 2]))
      expect(
        step(
          "sct",
          { ...epq, files: ["E_old.sct", "Q.sct", "P.sct"] },
          o.map((i) => [p, q, e][i]),
          "replace",
        ).taken,
      ).toEqual(["E.sct", "Q.sct", "P.sct"]);
    // and E after P where it was loaded there
    const peq = history("sct", [p, ["E_old.sct", E], q]);
    for (const o of perms([0, 1, 2]))
      expect(
        step(
          "sct",
          peq,
          o.map((i) => [p, q, e][i]),
          "replace",
        ).taken,
      ).toEqual(["P.sct", "E.sct", "Q.sct"]);
  });
  it("a file that was never loaded does not take the place of a loaded one that is left out", () => {
    const E = fixes(wp("EA", 40, 1), wp("EB", 40, 2), wp("EC", 40, 3));
    const L = fixes(wp("LA", 45, 1), wp("LB", 45, 2), wp("LC", 45, 3), wp("LD", 45, 4));
    const el = history("sct", [
      ["E.sct", E],
      ["L.sct", L],
    ]);
    // every name of N is loaded, three of them L's — but it holds one of the three E brought
    const N = fixes(wp("EA", 40, 1), wp("LA", 50, 1), wp("LB", 51, 2), wp("LC", 52, 3));
    for (const picked of [
      [
        ["N.sct", N],
        ["L.sct", L],
      ],
      [
        ["L.sct", L],
        ["N.sct", N],
      ],
    ] as [string, SctData][][]) {
      const t = step("sct", el, picked, "replace");
      expect([t.taken, t.stands]).toEqual([
        ["L.sct", "N.sct"],
        [-1, -1],
      ]);
      expect(t.data.waypoints.find((w: any) => w.name === "LA").lat).toBe(45);
    }
    // M holds all E brought and its five names are all loaded — two of them only since L:
    // E's own file had every name of its own in the lists by the end of E's stretch
    const M = fixes(...E.waypoints, wp("LA", 50, 1), wp("LB", 51, 2));
    for (const picked of [
      [
        ["M.sct", M],
        ["L.sct", L],
      ],
      [
        ["L.sct", L],
        ["M.sct", M],
      ],
    ] as [string, SctData][][]) {
      const t = step("sct", el, picked, "replace");
      expect([t.taken, t.stands]).toEqual([
        ["L.sct", "M.sct"],
        [-1, -1],
      ]);
      expect(t.data.waypoints.find((w: any) => w.name === "LA").lat).toBe(45);
    }
    // E as earlier data, L's next cycle (two fixes dropped, one moved, two new) by its name,
    // and X, never loaded, that holds three of L's names: E, L, X whatever the pick order
    const m = step("sct", { data: E }, [["L.sct", L]], "merge");
    const L2 = fixes(wp("LD", 45, 4), wp("LA", 46, 1), wp("NA", 47, 1), wp("NB", 47, 2));
    const X = fixes(wp("LA", 50, 1), wp("LB", 50, 2), wp("LC", 50, 3));
    const three: [string, SctData][] = [
      ["X.sct", X],
      ["L.sct", L2],
      ["E.sct", E],
    ];
    for (const o of perms([0, 1, 2])) {
      const t = step(
        "sct",
        m,
        o.map((i) => three[i]),
        "replace",
      );
      expect(t.taken).toEqual(["E.sct", "L.sct", "X.sct"]);
      expect(t.data.waypoints.find((w: any) => w.name === "LA").lat).toBe(46);
    }
  });
  it("airports and runways are names too; entries decide between files that hold the same names", () => {
    const sctOf = (o: Parameters<typeof sctText>[0]) => parseSectorFile(sctText(o));
    const pairs: [SctData, SctData][] = [
      [
        sctOf({
          airports: [
            ["LFAA", 48, 2],
            ["LFAB", 48.6, 2.6],
          ],
        }),
        sctOf({
          airports: [
            ["LFAA", 44, 0],
            ["LFAC", 44.1, 0.1],
          ],
        }),
      ],
      [
        sctOf({ runways: [rwy("LFAA", "09", "27"), rwy("LFAB", "04", "22")] }),
        sctOf({ runways: [rwy("LFAA", "09", "27", 48.3, 2.4), rwy("LFAC", "01", "19")] }),
      ],
      // the same one runway with other details: the second brought nothing, the first is known by its entry
      [
        sctOf({ runways: [rwy("LFAA", "09", "27")] }),
        sctOf({ runways: [rwy("LFAA", "09", "27", 48.3, 2.4)] }),
      ],
    ];
    for (const [one, two] of pairs) {
      expect(one.airports.length + one.runways.length).toBeGreaterThan(0);
      expect(two.airports.length + two.runways.length).toBeGreaterThan(0);
      for (const [x, y] of [
        [one, two],
        [two, one],
      ]) {
        const old = history("sct", [
          ["x_old.sct", x],
          ["y_old.sct", y],
        ]);
        for (const picked of [
          [
            ["y.sct", y],
            ["x.sct", x],
          ],
          [
            ["x.sct", x],
            ["y.sct", y],
          ],
        ] as [string, SctData][][]) {
          const t = step("sct", old, picked, "replace");
          expect(t.taken).toEqual(["x.sct", "y.sct"]);
          expect(t.data).toEqual(old.data);
        }
      }
    }
  });
  it("what a name is in a sector file: a runway by its airport AND its ends; an entry is a fix with its type, an airport with its place", () => {
    const sctOf = (o: Parameters<typeof sctText>[0]) => parseSectorFile(sctText(o));
    const apts = Array.from({ length: 10 }, (_, i) => `LFA${i}`);
    // ten runways 09/27; a file with 04/22 at the same ten airports holds none of those names
    const rw = (a: string, b: string) => sctOf({ runways: apts.map((x) => rwy(x, a, b)) });
    expect(rw("09", "27").runways.length).toBe(10);
    expect(
      step("sct", { data: rw("09", "27") }, [["N.sct", rw("04", "22")]], "replace").stands,
    ).toEqual([-1]);
    expect(
      step("sct", { data: rw("09", "27") }, [["N.sct", rw("09", "27")]], "replace").stands,
    ).toEqual([0]);
    // ten airports: the file that has them where they are loaded, not the one that moved them
    const ap = (lat: number) => sctOf({ airports: apts.map((x, i) => [x, lat, i]) });
    expect(ap(48).airports.length).toBe(10);
    expect(
      step(
        "sct",
        { data: ap(48) },
        [
          ["moved.sct", ap(44)],
          ["same.sct", ap(48)],
        ],
        "replace",
      ).taken,
    ).toEqual(["same.sct", "moved.sct"]);
    // one name as a VOR: the file that has it as a VOR, not the one with an NDB at that place
    const vor = sctOf({ vor: [["ABC", 48, 2]] });
    const ndb = sctOf({ ndb: [["ABC", 48, 2]] });
    expect([vor.waypoints[0].type, ndb.waypoints[0].type]).toEqual(["VOR", "NDB"]);
    const t = step(
      "sct",
      { data: vor },
      [
        ["ndb.sct", ndb],
        ["vor.sct", vor],
      ],
      "replace",
    );
    expect([t.taken, t.data.waypoints]).toEqual([["vor.sct", "ndb.sct"], vor.waypoints]);
  });
  it("one file, no file, nothing loaded, one name twice", () => {
    expect(step("sct", pqr, [q], "replace").taken).toEqual(["Q.sct"]);
    expect(sctTake(pqr.data, pqr.files, pqr.parts, [])).toEqual({ order: [], stands: [] });
    // nothing loaded: as picked
    expect(step("sct", null, [q, p], "replace").taken).toEqual(["Q.sct", "P.sct"]);
    // two picked files of one loaded name: both at its place, as picked
    expect(
      sctTake(pqr.data, pqr.files, pqr.parts, [
        { name: "R.sct", data: R },
        { name: "P.sct", data: moved(P) },
        { name: "P.sct", data: P },
      ]),
    ).toEqual({ order: [1, 2, 0], stands: [-1, -1, -1] });
    // odd entries in the lists do not break it
    const odd = { ...emptySct(), waypoints: [null, { name: null }, wp("CF27", 48, 2)] as any[] };
    expect(() => sctTake(odd, undefined, undefined, [{ name: "x.sct", data: odd }])).not.toThrow();
  });

  describe("ESE files", () => {
    const FIXES = [
      "ALPHA",
      "BRAVO",
      "CHARL",
      "DELTA",
      "ECHOO",
      "FRANK",
      "GOLFF",
      "HOTEL",
      "INDIA",
      "JULIE",
    ];
    const eseOf = (o: Parameters<typeof eseText>[0]) => parseESE(eseText(o)) as EseData;
    it("by the list; under other names; as earlier data", () => {
      const ab = history("ese", [a, b]);
      expect(step("ese", ab, [b, a], "replace").taken).toEqual(["A.ese", "B.ese"]);
      for (const [x, y] of [
        [a, b],
        [b, a],
      ]) {
        const old = history("ese", [
          ["x_old.ese", x[1]],
          ["y_old.ese", y[1]],
        ]);
        for (const picked of [
          [y, x],
          [x, y],
        ]) {
          const t = step("ese", old, picked, "replace");
          expect([t.taken, t.stands]).toEqual([
            [x[0], y[0]],
            [0, 1],
          ]);
          expect(t.data).toEqual(old.data);
        }
      }
      const m = step("ese", { data: A_ESE() }, [b], "merge");
      expect(m.files).toEqual([EARLIER, "B.ese"]);
      expect(step("ese", m, [b, a], "replace").taken).toEqual(["A.ese", "B.ese"]);
    });
    it("what a next cycle keeps: a STAR without its validity number, a position by its callsign", () => {
      const base = eseOf({
        positions: FIXES.map((_, i) => position(`LF${i}A_TWR`, "118.100")),
        stars: FIXES.map((f) => star("LFAA", "09", `${f}1A`, `${f} LOCAL`)),
      });
      // every STAR renumbered, every position on a new frequency: by the keys of the merge
      // (STAR name, callsign and frequency) nothing of this file is loaded
      const next = eseOf({
        positions: FIXES.map((_, i) => position(`LF${i}A_TWR`, "118.105")),
        stars: FIXES.map((f) => star("LFAA", "09", `${f}2A`, `${f} LOCAL`)),
      });
      expect([base.positions.length, base.stars.length]).toEqual([10, 10]);
      expect([next.positions.length, next.stars.length]).toEqual([10, 10]);
      expect(combineEse(base, [next]).stats.positions.already).toBe(0);
      expect(combineEse(base, [next]).stats.stars.already).toBe(0);
      const o: [string, EseData] = [
        "O.ese",
        eseOf({ positions: [position("LFZZ_TWR", "120.100")] }),
      ];
      const m = step("ese", { data: base }, [o], "merge");
      const t = step("ese", m, [o, ["N.ese", next]], "replace");
      expect([t.taken, t.stands]).toEqual([
        ["N.ese", "O.ese"],
        [0, -1],
      ]);
      // the names of the real packages: a transition and a STAR, each with its number
      const composite = (n: string) =>
        eseOf({ stars: FIXES.map((f) => star("LFPG", "09L", `${f}9ExLORNI${n}`, `${f} LORNI`)) });
      expect(composite("1E").stars.length).toBe(10);
      expect(
        step("ese", { data: composite("1E") }, [o, ["N.ese", composite("2E")]], "replace").stands,
      ).toEqual([0, -1]);
      // another STAR at the same airport is another name
      const other = eseOf({
        stars: FIXES.map((f) => star("LFPG", "09L", `${f}9ExOKIPA1E`, `${f} OKIPA`)),
      });
      expect(other.stars.length).toBe(10);
      expect(
        step("ese", { data: composite("1E") }, [o, ["N.ese", other]], "replace").stands,
      ).toEqual([-1, -1]);
      // …and so is the same STAR to another runway, or at another airport
      for (const [apt, rw] of [
        ["LFPG", "27R"],
        ["LFPO", "09L"],
      ]) {
        const elsewhere = eseOf({
          stars: FIXES.map((f) => star(apt, rw, `${f}9ExLORNI1E`, `${f} LORNI`)),
        });
        expect(elsewhere.stars.length).toBe(10);
        expect(
          step("ese", { data: composite("1E") }, [["N.ese", elsewhere]], "replace").stands,
        ).toEqual([-1]);
      }
      // the number of every part of a name goes — the transition's too, with or without a
      // letter after it, of one digit or two — and nothing else of the name does
      const named = (name: (f: string) => string) =>
        eseOf({ stars: FIXES.map((f) => star("LFPG", "09L", name(f), `${f} LORNI`)) });
      const same = (was: (f: string) => string, now: (f: string) => string) => {
        expect([named(was).stars.length, named(now).stars.length]).toEqual([10, 10]);
        return (
          step("ese", { data: named(was) }, [["N.ese", named(now)]], "replace").stands[0] === 0
        );
      };
      expect(
        same(
          (f) => `${f}9ExLORNI1E`,
          (f) => `${f}1FxLORNI2E`,
        ),
      ).toBe(true);
      expect(
        same(
          (f) => `${f}9ExLORNI1E`,
          (f) => `${f}10ExLORNI1E`,
        ),
      ).toBe(true);
      expect(
        same(
          (f) => `${f}4`,
          (f) => `${f}5`,
        ),
      ).toBe(true);
      expect(
        same(
          (f) => `${f}9ExLORNI1E`,
          (f) => `${f.toLowerCase()}9ExLORNI2E`,
        ),
      ).toBe(true);
      // (a digit that is not a part's number stays: these are other names)
      expect(
        same(
          (f) => `${f}1ABxLORNI1E`,
          (f) => `${f}2ABxLORNI1E`,
        ),
      ).toBe(false);
      // a position is known by its callsign, in any case, whatever its frequency and details;
      // which of two files holds a stretch to the letter goes by the whole line
      const posOf = (cs: (i: number) => string, f = "118.100", label = "") =>
        eseOf({
          positions: FIXES.map((_, i) =>
            label ? `${cs(i)}:${label}:${f}:XX:X:LFXX:CTR:-:-:0000:0000` : position(cs(i), f),
          ),
        });
      const twr = (i: number) => `LF${i}A_TWR`;
      expect(
        step(
          "ese",
          { data: posOf(twr) },
          [["N.ese", posOf((i) => twr(i).toLowerCase(), "118.105")]],
          "replace",
        ).stands,
      ).toEqual([0]);
      expect(
        step(
          "ese",
          { data: posOf(twr) },
          [
            ["renamed.ese", posOf(twr, "118.100", "Another name")],
            ["same.ese", posOf(twr)],
          ],
          "replace",
        ).taken,
      ).toEqual(["same.ese", "renamed.ese"]);
    });
    it("positions and STARs count together", () => {
      const base = eseOf({
        positions: FIXES.map((_, i) => position(`LF${i}A_TWR`, "118.100")),
        stars: FIXES.map((f) => star("LFAA", "09", `${f}1A`, `${f} LOCAL`)),
      });
      // the STARs of the loaded package with other positions, and the reverse: half of each
      const starsOnly = eseOf({
        positions: FIXES.map((_, i) => position(`LX${i}B_TWR`, "119.100")),
        stars: FIXES.map((f) => star("LFAA", "09", `${f}1A`, `${f} LOCAL`)),
      });
      const posOnly = eseOf({
        positions: FIXES.map((_, i) => position(`LF${i}A_TWR`, "118.100")),
        stars: FIXES.map((f) => star("LFBB", "14", `${f}1B`, `${f} LOCAL`)),
      });
      for (const f of [base, starsOnly, posOnly])
        expect([f.positions.length, f.stars.length]).toEqual([10, 10]);
      const o: [string, EseData] = [
        "O.ese",
        eseOf({ positions: [position("LFZZ_TWR", "120.100")] }),
      ];
      const m = step("ese", { data: base }, [o], "merge");
      for (const half of [starsOnly, posOnly])
        expect(step("ese", m, [["H.ese", half], o], "replace").taken).toEqual(["O.ese", "H.ese"]);
      expect(step("ese", m, [["H.ese", clone(base)], o], "replace").taken).toEqual([
        "H.ese",
        "O.ese",
      ]);
    });
    it("entries decide between files that hold the same names", () => {
      // the same callsign and STAR in both files, with other details
      const one = eseOf({
        positions: [position("LFFF_CTR", "128.100")],
        stars: [star("LFAA", "09", "ALPHA1A", "ALPHA BRAVO")],
      });
      const two = eseOf({
        positions: ["LFFF_CTR:Paris Control:128.100:XX:X:LFXX:CTR:-:-:0000:0000"],
        stars: [star("LFAA", "09", "ALPHA1A", "ALPHA CHARL")],
      });
      expect([
        one.positions.length,
        one.stars.length,
        two.positions.length,
        two.stars.length,
      ]).toEqual([1, 1, 1, 1]);
      for (const [x, y] of [
        [one, two],
        [two, one],
      ]) {
        const old = history("ese", [
          ["x_old.ese", x],
          ["y_old.ese", y],
        ]);
        for (const picked of [
          [
            ["y.ese", y],
            ["x.ese", x],
          ],
          [
            ["x.ese", x],
            ["y.ese", y],
          ],
        ] as [string, EseData][][]) {
          const t = step("ese", old, picked, "replace");
          expect(t.taken).toEqual(["x.ese", "y.ese"]);
          expect(t.data).toEqual(old.data);
        }
      }
    });
    it("a file of sectors and COPX only has no name to be known by: it is new, and follows", () => {
      const lines = eseOf({
        airspace: [copx("ZULU", "LFFF·A·000·195", "LFEE·E·000·195", "FL110")],
      });
      const outlines = eseOf({ airspace: [sector("LFZZ", "Z", [40, 0, 41, 1])] });
      expect(lines.positions.length + lines.stars.length).toBe(0);
      expect(lines.copx.length).toBe(1);
      expect([outlines.positions.length, outlines.stars.length, outlines.copx.length]).toEqual([
        0, 0, 0,
      ]);
      expect(Object.keys(outlines.firBounds)).toEqual(["LFZZ"]);
      // 7.14 had A; 7.15.0 merged B: the two unchanged and such a file, in any order
      const m = step("ese", { data: A_ESE() }, [b], "merge");
      for (const extra of [lines, outlines]) {
        const three: [string, EseData][] = [["EVENT.ese", extra], b, a];
        for (const o of perms([0, 1, 2])) {
          const t = step(
            "ese",
            m,
            o.map((i) => three[i]),
            "replace",
          );
          expect(t.taken).toEqual(["A.ese", "B.ese", "EVENT.ese"]);
          expect([...eseChanged(m.data, t.data).positions]).toEqual([]);
        }
      }
      // loaded first under another name, it is still new: it has nothing another file could take from it
      const old = history("ese", [
        ["x_old.ese", lines],
        ["y_old.ese", A_ESE()],
      ]);
      expect(step("ese", old, [["L.ese", lines], a], "replace").taken).toEqual(["A.ese", "L.ese"]);
    });
  });

  it("with the files that were loaded, under any names and picked in any order, a REPLACE is the loaded data again (seeded)", () => {
    let seed = 20261212;
    const rnd = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const int = (n: number) => Math.floor(rnd() * n);
    const some = <T>(l: T[], share: number) => l.filter(() => rnd() < share);
    const shuffled = <T>(l: T[]) =>
      l
        .map((x) => [rnd(), x] as [number, T])
        .sort((x, y) => x[0] - y[0])
        .map(([, x]) => x);
    const sctFile = (): SctData => ({
      // names from a common stock, each at one of three places
      waypoints: some(
        Array.from({ length: 24 }, (_, i) => i),
        0.4,
      ).map((i) => wp(`N${i}`, 40 + int(3), i)),
      airports: some([0, 1, 2, 3, 4], 0.4).map((i) => ({
        name: `LFA${i}`,
        lat: 40 + int(2),
        lon: i,
        type: "AIRPORT",
      })),
      runways: some([0, 1, 2, 3], 0.4).map((i) => ({
        airport: `LFA${i}`,
        ident1: "09",
        ident2: "27",
        hdg1: 90 + int(2),
      })),
    });
    const eseFile = (): EseData => ({
      ...emptyEse(),
      positions: some(
        Array.from({ length: 10 }, (_, i) => i),
        0.4,
      ).map((i) => ({
        callsign: `LF${i}_CTR`,
        name: `name ${int(2)}`,
        freq: `12${int(2)}.000`,
        type: "CTR",
      })),
      stars: some(
        Array.from({ length: 10 }, (_, i) => i),
        0.4,
      ).map((i) => ({
        airport: "LFAA",
        runway: "09",
        name: `STAR${String.fromCharCode(65 + i)}${1 + int(2)}A`,
        waypoints: ["A", `B${int(2)}`],
        iaf: "A",
      })),
      gates: some([0, 1, 2], 0.5).map((i) => ({ icao: "LFAA", label: `G${i}`, lat: 48, lon: i })),
    });
    let checked = 0;
    let stoodIn = 0;
    for (let n = 0; n < 3000; n++) {
      const kind: Kind = n % 2 ? "ese" : "sct";
      const count = 2 + int(3);
      const files: [string, any][] = Array.from({ length: count }, (_, i) => [
        `f${i}_old.${kind}`,
        kind === "sct" ? sctFile() : eseFile(),
      ]);
      // (a file with no fix, airport or runway — no position or STAR — is known by nothing:
      // it follows the others, and the lists it is not known by come out in another order)
      if (files.some(([, d]) => !KINDS[kind].lens(d).some((l: number) => l))) continue;
      // loaded: as 7.14 left the first one (no name), or by a REPLACE of the first one or two;
      // the others merged one at a time or two together
      let was: Kept;
      let at: number;
      if (rnd() < 0.3) {
        was = { data: files[0][1] };
        at = 1;
      } else {
        at = 1 + int(Math.min(2, count));
        was = step(kind, null, files.slice(0, at), "replace");
      }
      // (a file merged as the next copy of a loaded one takes that one's place from then on —
      // the test above — so the refresh is then NOT the loaded data again: left out here)
      let copies = false;
      while (at < count) {
        const size = 1 + int(Math.min(2, count - at));
        const m = step(kind, was, files.slice(at, at + size), "merge");
        if (m.stands.some((e) => e >= 0)) copies = true;
        was = m;
        at += size;
      }
      if (copies) continue;
      // picked again, each under its name or another, in any order
      const picked = shuffled(
        files.map(([name, d]): [string, any] => [rnd() < 0.5 ? name : `new_${name}`, d]),
      );
      const t = step(kind, was, picked, "replace");
      expect(t.data).toEqual(was.data);
      checked++;
      if (t.stands.some((e) => e >= 0)) stoodIn++;
    }
    expect(checked).toBeGreaterThan(1500);
    expect(stoodIn).toBeGreaterThan(700);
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
  it("fileList: a merged file that stands for an entry is named beside it", () => {
    const was = [EARLIER, "b.sct", "c.sct"];
    expect(fileList(was, ["a.sct"], true, [0])).toEqual([EARLIER, "a.sct", "b.sct", "c.sct"]);
    expect(fileList(was, ["a.sct"], true, [1])).toEqual([EARLIER, "b.sct", "a.sct", "c.sct"]);
    expect(fileList(was, ["a.sct"], true, [2])).toEqual([EARLIER, "b.sct", "c.sct", "a.sct"]);
    // several: each beside its own entry, two for one entry in the order taken, the others at the end
    expect(fileList(was, ["x.sct", "y.sct", "z.sct", "n.sct"], true, [1, 0, 1, -1])).toEqual([
      EARLIER,
      "y.sct",
      "b.sct",
      "x.sct",
      "z.sct",
      "c.sct",
      "n.sct",
    ]);
    // a name the list has stays where it is, whatever it stands for; no entry of that number: the end
    expect(fileList(was, ["c.sct"], true, [0])).toEqual(was);
    expect(fileList(was, ["a.sct", "a.sct"], true, [0, 1])).toEqual([
      EARLIER,
      "a.sct",
      "b.sct",
      "c.sct",
    ]);
    expect(fileList(was, ["a.sct"], true, [7])).toEqual([...was, "a.sct"]);
    expect(fileList(was, ["a.sct"], true, [NaN])).toEqual([...was, "a.sct"]);
    // with no names kept, the one entry is earlier data
    expect(fileList(undefined, ["a.sct"], true, [0])).toEqual([EARLIER, "a.sct"]);
    // a new name given twice is named once
    expect(fileList(["a.sct"], ["n.sct", "n.sct"], true, [-1, -1])).toEqual(["a.sct", "n.sct"]);
    // a REPLACE starts the list, whatever stood
    expect(fileList(was, ["a.sct", "a.sct", "b.sct"], false, [0, 0, 1])).toEqual([
      "a.sct",
      "b.sct",
    ]);
  });
  it("loadedList: the names as kept, once each; none is earlier data", () => {
    expect(loadedList(["a.sct", "b.sct"])).toEqual(["a.sct", "b.sct"]);
    // (the entry numbers of sctTake and fileList are places in this list)
    expect(loadedList(["a.sct", "b.sct", "a.sct", "", 7, null])).toEqual(["a.sct", "b.sct"]);
    for (const none of [undefined, null, [], "a.sct", {}, [""], [0]])
      expect(loadedList(none)).toEqual([EARLIER]);
  });
  it("partList: of a list with names but no starts, a file merged by its name keeps its own part", () => {
    // (a bundle from elsewhere: two names, no starts) — A merged by its name, then B by its
    const list = ["A.sct", "B.sct"];
    const p1 = partList(undefined, list, [606, 0, 0], ["A.sct"], [[606, 0, 0]], true, [-1]);
    expect(p1).toEqual([["A.sct", 606, 0, 0]]);
    expect(partList(p1, list, [608, 0, 0], ["B.sct"], [[608, 0, 0]], true, [-1])).toEqual([
      ["A.sct", 606, 0, 0],
      ["B.sct", 608, 0, 0],
    ]);
    // the same through the load steps: a refresh under new names is then taken as loaded
    const wp = (name: string, lat: number, lon: number) => ({ name, lat, lon, type: "FIXES" });
    const fixes = (...waypoints: any[]): SctData => ({ ...emptySct(), waypoints });
    const wp6 = (tag: string, lat: number) => [
      ...Array.from({ length: 300 }, (_, i) =>
        wp(`${tag}${String(i).padStart(3, "0")}`, lat, i / 100),
      ),
      ...Array.from({ length: 6 }, (_, i) => wp(`CF0${i}`, lat, i)),
    ];
    const A = fixes(...wp6("AA", 48));
    const B = fixes(...wp6("BB", 44));
    const plus = (d: SctData, tag: string, n: number) =>
      fixes(...d.waypoints, ...Array.from({ length: n }, (_, i) => wp(`${tag}N${i}`, 40, i)));
    let was: Kept = { data: combineSct(emptySct(), [A, B]).data, files: list };
    was = step("sct", was, [["A.sct", plus(A, "A", 2)]], "merge");
    was = step("sct", was, [["B.sct", plus(B, "B", 25)]], "merge");
    // (306 fixes each, six of them shared: 606 loaded)
    expect(was.parts).toEqual([
      ["A.sct", 606, 0, 0],
      ["B.sct", 608, 0, 0],
    ]);
    for (const picked of [
      [
        ["A_new.sct", plus(A, "A", 2)],
        ["B_new.sct", plus(B, "B", 25)],
      ],
      [
        ["B_new.sct", plus(B, "B", 25)],
        ["A_new.sct", plus(A, "A", 2)],
      ],
    ] as [string, SctData][][]) {
      const t = step("sct", was, picked, "replace");
      expect([t.taken, t.stands]).toEqual([
        ["A_new.sct", "B_new.sct"],
        [0, 1],
      ]);
      expect([...sctChanged(was.data, t.data).fixes]).toEqual([]);
    }
  });
  it("partList: what a merged file brought while it stood for an entry is kept under that entry's name", () => {
    const kept = [
      ["a.sct", 0, 0, 0],
      ["b.sct", 4, 0, 0],
    ];
    const list = ["a.sct", "b.sct"];
    const lens = [9, 0, 0];
    // b's next copy under a new name, standing for entry 1; a file that stands for nothing
    expect(
      partList(
        kept,
        list,
        lens,
        ["b_new.sct", "n.sct"],
        [
          [9, 0, 0],
          [10, 0, 0],
        ],
        true,
        [1, -1],
      ),
    ).toEqual([...kept, ["b.sct", 9, 0, 0], ["n.sct", 10, 0, 0]]);
    // the name beside the entry (as fileList then writes it) has no stretch of its own: a file
    // merged again under it, or under a name beside that one, goes to the entry before them
    const beside = ["a.sct", "a_2614.sct", "a_2613.sct", "b.sct", "b_new.sct"];
    expect(
      partList(
        kept,
        beside,
        lens,
        ["a_2613.sct", "a_2614.sct", "b_new.sct", "b.sct"],
        [
          [9, 0, 0],
          [9, 0, 0],
          [9, 0, 0],
          [9, 0, 0],
        ],
        true,
        [-1, -1, -1, -1],
      ),
    ).toEqual([
      ...kept,
      ["a.sct", 9, 0, 0],
      ["a.sct", 9, 0, 0],
      ["b.sct", 9, 0, 0],
      ["b.sct", 9, 0, 0],
    ]);
    // where no entry before it has a stretch on record, a name keeps its own
    expect(
      partList(undefined, ["x.sct", "y.sct"], lens, ["y.sct"], [[9, 0, 0]], true, [-1]),
    ).toEqual([["y.sct", 9, 0, 0]]);
    // a REPLACE names every part after its file, whatever it stood for
    expect(partList(kept, list, lens, ["b_new.sct"], [[0, 0, 0]], false, [1])).toEqual([
      ["b_new.sct", 0, 0, 0],
    ]);
  });
  it("metaFor: the names and starts of a kind go with lists of the lengths kept beside them", () => {
    const sct = { waypoints: [1, 2, 3], airports: [1], runways: [] };
    // one FIR, its one line with a sector number (closed sector, as 7.12.0 and later parse it)
    const ese = {
      positions: [1],
      stars: [1, 2],
      copx: [],
      gates: [1],
      firBounds: { LFFF: [[46, 1, 47, 2, 0, 0, 3]] },
    };
    expect([sctLengths(sct), eseLengths(ese)]).toEqual([
      [3, 1, 0],
      [1, 2, 0, 1, 1, 1],
    ]);
    expect([
      sctLengths(null),
      eseLengths(undefined),
      sctLengths({ waypoints: "x" as any }),
    ]).toEqual([
      [0, 0, 0],
      [0, 0, 0, 0, 0, 0],
      [0, 0, 0],
    ]);
    const sctSays = {
      sctAt: 1,
      sctFiles: ["a.sct"],
      sctParts: [["a.sct", 0, 0, 0]],
      sctEnd: [3, 1, 0],
    };
    const eseSays = {
      eseAt: 2,
      eseFiles: ["a.ese"],
      eseParts: [["a.ese", 0, 0]],
      eseEnd: [1, 2, 0, 1, 1, 1],
      eseGen: 712,
    };
    const meta = frozen({ ...sctSays, ...eseSays });
    expect(metaFor(meta, sct, ese)).toEqual(meta);
    // sector lists of other lengths (a load made by 7.14.0 since): earlier data; the ESE's stays
    expect(metaFor(meta, { ...sct, waypoints: [1, 2] }, ese)).toEqual({ sctAt: 1, ...eseSays });
    // ESE lists of other lengths: the names, the starts and the mark go — a build before
    // 7.12.0 loads lists of the old shape and leaves the mark as it is; oldEse then goes by
    // what it sees
    expect(metaFor(meta, sct, { ...ese, firBounds: {} })).toEqual({ ...sctSays, eseAt: 2 });
    // …and where the lengths stay: the same file loaded again by such a build, its line
    // without the sector number
    const oldShape = { ...ese, firBounds: { LFFF: [[46, 1, 47, 2, 0, 0]] } };
    expect(eseLengths(oldShape).slice(0, 5)).toEqual(eseSays.eseEnd.slice(0, 5));
    expect(metaFor(meta, sct, oldShape)).toEqual({ ...sctSays, eseAt: 2 });
    // …and a mark with no lengths kept beside it (written before they were) stays
    expect(metaFor({ eseAt: 2, eseGen: 712 }, sct, ese)).toEqual({ eseAt: 2, eseGen: 712 });
    for (const other of [
      { ...ese, positions: [] },
      { ...ese, stars: [1] },
      { ...ese, copx: [1] },
      { ...ese, gates: [] },
    ])
      expect("eseFiles" in metaFor(meta, sct, other)).toBe(false);
    for (const other of [{ ...sct, airports: [] }, { ...sct, runways: [1] }, null])
      expect("sctFiles" in metaFor(meta, other, ese)).toBe(false);
    // no lengths kept (sb:meta of before they were): nothing to check
    const before = { sctAt: 1, sctFiles: ["a.sct"], eseAt: 2 };
    expect(metaFor(before, null, null)).toEqual(before);
    // lengths that are not a list of the right size say nothing for the names
    for (const end of ["3,1,0", [3, 1], [3, 1, 0, 0], null, 7, {}])
      expect("sctFiles" in metaFor({ ...meta, sctEnd: end }, sct, ese)).toBe(false);
    // what is no object comes back as it is
    for (const odd of [null, undefined, "x", 7, [1]]) expect(metaFor(odd, sct, ese)).toBe(odd);
  });
  it("partList: the starts kept so far, then those of the files taken", () => {
    const from = [
      [4, 1, 0],
      [6, 1, 2],
    ];
    const add = ["b.sct", "c.sct"];
    const mine = [
      ["b.sct", 4, 1, 0],
      ["c.sct", 6, 1, 2],
    ];
    const kept = [["a.sct", 0, 0, 0]];
    expect(partList(kept, ["a.sct"], [4, 1, 0], add, from, true)).toEqual([...kept, ...mine]);
    // a REPLACE starts afresh
    expect(partList(kept, ["a.sct"], [4, 1, 0], add, from, false)).toEqual(mine);
    // nothing kept: one name (or none) is all of the data, of several nothing is known
    expect(partList(undefined, ["a.sct"], [4, 1, 0], add, from, true)).toEqual([...kept, ...mine]);
    expect(partList(undefined, undefined, [4, 1, 0], add, from, true)).toEqual([
      [EARLIER, 0, 0, 0],
      ...mine,
    ]);
    expect(partList(undefined, ["a.sct", "z.sct"], [4, 1, 0], add, from, true)).toEqual(mine);
    // kept starts that do not fit the lists as they are (here: beyond them) count as none
    expect(partList([["a.sct", 5, 0, 0]], ["a.sct"], [4, 1, 0], add, from, true)).toEqual([
      ...kept,
      ...mine,
    ]);
    // ESE data has two lists
    expect(partList(undefined, [], [3, 9], ["b.ese"], [[3, 9]], true)).toEqual([
      [EARLIER, 0, 0],
      ["b.ese", 3, 9],
    ]);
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
    for (const [kind, data] of [
      ["sct", sct],
      ["ese", ese],
    ] as [Kind, any[]][]) {
      const names = NAMES.map((x) => `${x}.${kind}`);
      const files = names.map((n, i): [string, any] => [n, data[i]]);
      const all = [...files.keys()];
      const back = [...all].reverse();
      // loaded under these names; under other names; the first as 7.14 left it and the others merged since
      const named = history(kind, files);
      const old = history(
        kind,
        files.map(([n, d]): [string, any] => [`old_${n}`, d]),
      );
      const upgraded = files
        .slice(1)
        .reduce<Kept>((was, f) => step(kind, was, [f], "merge"), { data: data[0] });
      expect(upgraded.files).toEqual([EARLIER, ...names.slice(1)]);
      for (const was of [named, old, upgraded])
        for (const o of [all, back]) {
          const t = step(
            kind,
            was,
            o.map((i) => files[i]),
            "replace",
          );
          expect(t.taken).toEqual(names);
          // …and the REPLACE stores what is loaded, to the letter
          expect(JSON.stringify(t.data)).toBe(JSON.stringify(named.data));
        }
    }
    const ab = combineSct(emptySct(), sct).data;
    const abe = combineEse(emptyEse(), ese).data;
    const same = sctChanged(ab, ab);
    expect([same.fixes.size, same.airports.size, same.runways.size]).toEqual([0, 0, 0]);
    expect(eseChanged(abe, abe).positions.size).toBe(0);
    // taken the other way round, the names the packages place differently would move
    const flipped = sctChanged(ab, combineSct(emptySct(), [...sct].reverse()).data);
    expect(flipped.fixes.size).toBe(combineSct(sct[0], sct.slice(1)).stats.elsewhere.length);
    expect(combineSct(ab, sct).stats.altered).toEqual([]);
  });
  it("a next cycle of the first package keeps its place: named, as earlier data, renamed, with only it loaded, merged first", () => {
    const { sct, ese } = load();
    // a tenth of its fixes moved; a third of its STARs revised, every STAR of its busiest
    // airport renumbered (ROXOG1H → ROXOG2H), a quarter of its positions renamed
    const next = clone(sct[0]);
    next.waypoints.forEach((w: any, i: number) => {
      if (i % 10 === 0) w.lat += 0.5;
    });
    const nextEse = clone(ese[0]);
    const perAirport = new Map<string, number>();
    for (const s2 of nextEse.stars)
      perAirport.set(s2.airport, (perAirport.get(s2.airport) || 0) + 1);
    const busiest = [...perAirport].sort((x, y) => y[1] - x[1])[0][0];
    let renumbered = 0;
    nextEse.stars.forEach((s2: any, i: number) => {
      if (i % 3 === 0) s2.waypoints = [...s2.waypoints, "ZZNEW"];
      if (s2.airport !== busiest) return;
      const name = s2.name.replace(
        /(\d)([A-Z]?)(?=x|$)/g,
        (_m: string, d: string, l: string) => `${(+d % 9) + 1}${l}`,
      );
      if (name !== s2.name) renumbered++;
      s2.name = name;
    });
    // (more than a tenth of its STARs: by their full names this file would not be known again)
    expect(renumbered).toBeGreaterThan(nextEse.stars.length / 10);
    nextEse.positions.forEach((p: any, i: number) => {
      if (i % 4 === 0) p.name = `${p.name} (new)`;
    });
    for (const [kind, data, cycle] of [
      ["sct", sct, next],
      ["ese", ese, nextEse],
    ] as [Kind, any[], any][]) {
      const names = NAMES.map((x) => `${x}.${kind}`);
      const files = names.map((n, i): [string, any] => [n, data[i]]);
      // the others in front of the next cycle
      const picked: [string, any][] = [...files.slice(1), [names[0], cycle]];
      const renamed = picked.map(([n, d]): [string, any] => [`2613_${n}`, d]);
      const upgraded = files
        .slice(1)
        .reduce<Kept>((was, f) => step(kind, was, [f], "merge"), { data: data[0] });
      for (const was of [history(kind, files), upgraded]) {
        expect(step(kind, was, picked, "replace").taken[0]).toBe(names[0]);
        expect(step(kind, was, renamed, "replace").taken).toEqual(names.map((n) => `2613_${n}`));
      }
      // only the first package loaded — under its name, as 7.14 left it, as pasted text — and the
      // others, never loaded, picked along with its next cycle: they are new and follow
      for (const was of [
        history(kind, [files[0]]),
        { data: data[0] },
        { data: data[0], files: ["pasted text"] },
      ]) {
        expect(step(kind, was, picked, "replace").taken[0]).toBe(names[0]);
        expect(step(kind, was, renamed, "replace").taken[0]).toBe(`2613_${names[0]}`);
      }
      // merged instead (on its own, or with the others in front): named beside the earlier data,
      // so the REPLACE after it takes the first package first again
      for (const merged of [[picked[picked.length - 1]], picked]) {
        const m = step(kind, upgraded, merged, "merge");
        expect(m.files).toEqual([EARLIER, ...names]);
        for (const again of [picked, [...picked].reverse()])
          expect(step(kind, m, again, "replace").taken).toEqual(names);
      }
    }
    // …also when ONE position of it changed and nothing else
    const one = clone(ese[0]);
    one.positions[0].name = `${one.positions[0].name} (new)`;
    const eseNames = NAMES.map((x) => `${x}.ese`);
    for (const was of [history("ese", [[eseNames[0], ese[0]]]), { data: ese[0] }])
      for (const picked of [
        [
          [eseNames[1], ese[1]],
          [eseNames[0], one],
        ],
        [
          [eseNames[0], one],
          [eseNames[1], ese[1]],
        ],
      ] as [string, any][][])
        expect(step("ese", was, picked, "replace").taken).toEqual(eseNames.slice(0, 2));
  });
  it("the second package's next cycle merged on its own, then both under new names: taken as loaded", () => {
    const { sct, ese } = load();
    // ESE: every STAR of the airport both files have most STARs of gets its next number
    const per = (d: EseData) => {
      const m = new Map<string, number>();
      for (const x of d.stars) m.set(x.airport, (m.get(x.airport) || 0) + 1);
      return m;
    };
    const [c0, c1] = [per(ese[0]), per(ese[1])];
    const busiest = [...c0.keys()]
      .filter((a) => c1.has(a))
      .sort(
        (x, y) =>
          Math.min(c0.get(y)!, c1.get(y)!) - Math.min(c0.get(x)!, c1.get(x)!) || (x < y ? -1 : 1),
      )[0];
    const renumbered = (d: EseData) => {
      const out = clone(d);
      let n = 0;
      for (const x of out.stars) {
        if (x.airport !== busiest) continue;
        const name = x.name.replace(
          /(\d)([A-Z]?)(?=x|$)/g,
          (_m: string, dg: string, l: string) => `${(+dg % 9) + 1}${l}`,
        );
        if (name !== x.name) n++;
        x.name = name;
      }
      expect(n).toBeGreaterThan(20);
      return out;
    };
    // sector files: three fixes the second package has a cycle before the first
    const added = (d: SctData) => ({
      ...d,
      waypoints: [
        ...d.waypoints,
        ...[1, 2, 3].map((i) => ({ name: `ZZNW${i}`, lat: 40 + i, lon: 1, type: "FIXES" })),
      ],
    });
    for (const [kind, data, cycle] of [
      ["ese", ese, renumbered],
      ["sct", sct, added],
    ] as [Kind, any[], (d: any) => any][]) {
      const file = (i: number, c: number, d = data[i]): [string, any] => [
        `${NAMES[i]}_${c}.${kind}`,
        d,
      ];
      const loaded = [
        history(kind, [file(0, 2612), file(1, 2612)]),
        step(kind, { data: data[0] }, [file(1, 2612)], "merge"), // 7.14 had the first one
      ];
      for (const was of loaded) {
        const m = step(kind, was, [file(1, 2613, cycle(data[1]))], "merge");
        expect(m.stands).toEqual([1]);
        // what it brought is the second package's, not an entry of its own
        expect(m.parts[m.parts.length - 1][0]).toBe(file(1, 2612)[0]);
        const next = [file(1, 2614, cycle(data[1])), file(0, 2614, cycle(data[0]))];
        for (const picked of [next, [...next].reverse()]) {
          const t = step(kind, m, picked, "replace");
          expect(t.taken).toEqual([file(0, 2614)[0], file(1, 2614)[0]]);
          if (kind === "ese") expect(eseChanged(m.data, t.data).positions.size).toBe(0);
          else expect(sctChanged(m.data, t.data).fixes.size).toBe(0);
        }
        // the first package's next cycle merged on its own after that, then the files last
        // loaded picked again under their names
        const m2 = step(kind, m, [file(0, 2614, cycle(data[0]))], "merge");
        expect(m2.stands).toEqual([0]);
        const t2 = step(
          kind,
          m2,
          [file(1, 2613, cycle(data[1])), file(0, 2614, cycle(data[0]))],
          "replace",
        );
        expect(t2.taken).toEqual([file(0, 2614)[0], file(1, 2613)[0]]);
      }
    }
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
