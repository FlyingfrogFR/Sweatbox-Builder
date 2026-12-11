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
  storedChars,
  EARLIER,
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
  });
  it("runways: a loaded one is not added again, two of a new one stay two", () => {
    expect(data.runways.filter((r) => r.airport === "LFAA").length).toBe(2); // A's own pair
    expect(data.runways.filter((r) => r.airport === "LFBA").length).toBe(2); // as B wrote it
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
  it("the same ends at another level band is another line", () => {
    const lo = [[48, 2, 49, 2, 0, 19500, 0]];
    const hi = [[48, 2, 49, 2, 19500, 66000, 0]];
    expect(mergeFir(lo, hi).segs).toEqual([
      [48, 2, 49, 2, 0, 19500, 0],
      [48, 2, 49, 2, 19500, 66000, 1],
    ]);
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
  it("mergeFirBounds: an empty outline neither adds nor erases a FIR", () => {
    const base = { LFFF: a };
    const r = mergeFirBounds(base, { LFFF: [], LFXX: [] });
    expect(r).toEqual({ bounds: { LFFF: a }, added: [], joined: [] });
    expect(mergeFirBounds({ LFXX: [] }, { LFXX: b }).added).toEqual(["LFXX"]);
  });
});

describe("several files, and the same file again", () => {
  it("a batch is the files merged one after the other, first file first", () => {
    const one = combineSct(emptySct(), [A_SCT(), B_SCT()]);
    expect(one.data).toEqual(mergeSct(A_SCT(), B_SCT()).data);
    expect(one.stats.waypoints).toEqual({ before: 0, added: 11, already: 4, total: 11 });
    expect(one.stats.elsewhere).toEqual(["ABC", "20LOC"]);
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
  it("inside a FIR after the merge = inside it in one of the files; no line lost or invented", () => {
    const { sct, ese } = load();
    const abe = combineEse(ese[0], ese.slice(1)).data;
    const pts: { lat: number; lon: number }[] = sct.flatMap((s) => s.airports);
    for (let lat = 41; lat <= 52; lat += 0.137)
      for (let lon = -12; lon <= 10; lon += 0.171) pts.push({ lat, lon });
    let checked = 0,
      wrong = 0,
      lost = 0,
      invented = 0;
    const k = (s: number[]) => s.slice(0, 6).join(",");
    for (const fir of Object.keys(abe.firBounds)) {
      const each = ese.map((e) => e.firBounds[fir] || []);
      for (const p of pts) {
        checked++;
        if (insideFir(p, abe.firBounds[fir]) !== each.some((s) => insideFir(p, s))) wrong++;
      }
      const got = new Set(abe.firBounds[fir].map(k));
      const src = new Set(each.flat().map(k));
      for (const x of src) if (!got.has(x)) lost++;
      for (const x of got) if (!src.has(x)) invented++;
    }
    expect(checked).toBeGreaterThan(10000);
    expect({ wrong, lost, invented }).toEqual({ wrong: 0, lost: 0, invented: 0 });
  });
});
