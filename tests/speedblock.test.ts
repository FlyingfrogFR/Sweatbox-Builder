// The speed block (7.15.0): the PERFAC / PERFLINE blocks of the types a
// scenario flies, the filed TAS of each flight plan, IASVARIATION and the
// aircraft field in ICAO form. Port-only: a synthetic table, a synthetic
// scenario. With nothing asked for, the file is the one 7.14.0 wrote.
import { describe, it, expect } from "vitest";
import {
  parsePerformance,
  perfCruiseTas,
  perfLinesFor,
  filedTas,
  iasVariationOf,
  aircraftField,
  tasOfIas,
  tasOfMach,
} from "../src/core/perf";
import { generateSweatbox } from "../src/core/generateSweatbox";
import { emptyAc } from "../src/core/model";
import { parseScenario, resolveRoute, lint } from "../src/sim/engine";

// ---------- a performance table: two types, one of them twice, a rotor, junk ----------
const B738 = [
  "PERFAC:B738",
  "PERFLINE:030:240:240:210:0:0:0:3500:1500",
  "PERFLINE:050:240:240:210:0:0:0:3500:1687",
  "PERFLINE:100:250:250:250:0:0:0:3500:1875",
  "PERFLINE:150:290:290:280:0:0:0:2500:2062",
  "PERFLINE:200:290:290:280:0:0:0:2500:2250",
  "PERFLINE:250:290:290:280:0:0:0:2000:2437",
  "PERFLINE:300:0:0:0:078:079:078:1500:2625",
  "PERFLINE:350:0:0:0:078:079:078:1200:2812",
  "PERFLINE:400:0:0:0:078:079:078:900:3000",
];
const B77W_FIRST = [
  "PERFAC:B77W",
  "PERFLINE:030:200:230:210:0:0:0:2800:900",
  "PERFLINE:150:275:350:310:0:0:0:2200:1600",
  "PERFLINE:250:300:350:310:0:0:0:1700:2000",
  "PERFLINE:300:0:0:0:084:084:084:1450:2200",
];
const B77W = [
  "PERFAC:B77W",
  "PERFLINE:030:250:250:250:0:0:0:3500:1500",
  "PERFLINE:050:250:250:250:0:0:0:3500:1625",
  "PERFLINE:100:250:250:250:0:0:0:3500:1750",
  "PERFLINE:150:300:300:300:0:0:0:3000:1875",
  "PERFLINE:200:300:300:300:0:0:0:2500:2000",
  "PERFLINE:250:300:300:300:0:0:0:2000:2125",
  "PERFLINE:300:0:0:0:083:084:084:1500:2250",
  "PERFLINE:350:0:0:0:083:084:084:1200:2375",
  "PERFLINE:400:0:0:0:083:084:084:900:2500",
];
const R44 = ["PERFAC:R44:ROTOR", "PERFLINE:010:080:090:080:0:0:0:1000:800"];
const TEXT = [
  "; EuroScope aircraft performance",
  "  " + B738[0] + "  ",
  ...B738.slice(1),
  "not a performance line",
  ...B77W_FIRST,
  "PERFAC:EMPT", // no valid line: dropped
  "PERFLINE:030:abc:240:210:0:0:0:3500:1500",
  "PERFAC:TOOLONG", // more than four characters: dropped, and its lines with it
  "PERFLINE:030:240:240:210:0:0:0:3500:1500",
  ...R44,
  "",
  ...B77W, // the later block wins
].join("\r\n");
const TABLE = parsePerformance(TEXT);

// ---------- a scenario: two B77W and a B738 ----------
const AC = [
  {
    ...emptyAc(),
    callsign: "BAW1",
    type: "B77W",
    origin: "EGLL",
    dest: "OMDB",
    cruiseAlt: 38000,
    lat: 49.5,
    lon: 3.5,
    alt: 38000,
    simRoute: "ALPHA BRAVO",
    fpRoute: "ALPHA BRAVO",
  },
  {
    ...emptyAc(),
    callsign: "EZY2",
    type: "B738",
    origin: "LFPG",
    dest: "LFBO",
    cruiseAlt: 36000,
    lat: 49.2,
    lon: 3.2,
    alt: 30000,
    simRoute: "ALPHA BRAVO",
    fpRoute: "ALPHA BRAVO",
    reqAltWpt: "BRAVO",
    reqAltVal: "24000",
  },
  {
    // popped at FL240, cruising at FL330: the flight plan files the cruise level's TAS
    ...emptyAc(),
    callsign: "UAE3",
    type: "B77W",
    origin: "LFPG",
    dest: "OMDB",
    cruiseAlt: 33000,
    lat: 48.9,
    lon: 2.9,
    alt: 24000,
    simRoute: "ALPHA BRAVO",
    fpRoute: "ALPHA BRAVO",
  },
];
const SC = {
  name: "T",
  airportAlt: 0,
  ils: [],
  holdings: [],
  controllers: [{ callsign: "LFEE_CTR", freq: "128.300" }],
  aircraft: AC,
};
const gen = (opts: any = {}, sc: any = SC) =>
  generateSweatbox(sc, [], { initPseudoPilot: "LFEE_CTR", ...opts });
const LEGACY = gen();
const fpOf = (file: string) => file.split("\n").filter((l) => l.startsWith("$FP"));

describe("parsePerformance", () => {
  it("keeps the blocks of valid types as the file wrote them; the later block of a type wins", () => {
    expect(Object.keys(TABLE).sort()).toEqual(["B738", "B77W", "R44"]);
    expect(TABLE.B738).toEqual(B738);
    expect(TABLE.B77W).toEqual(B77W);
    // the PERFAC line kept whole (trimmed)
    expect(TABLE.R44[0]).toBe("PERFAC:R44:ROTOR");
    expect(TABLE.R44).toEqual(R44);
    // no block without a valid line, no type longer than four characters, no junk
    expect(TABLE.EMPT).toBeUndefined();
    expect(TABLE.TOOLONG).toBeUndefined();
    expect(
      Object.values(TABLE)
        .flat()
        .every((l) => /^PERF(AC|LINE):/.test(l)),
    ).toBe(true);
    for (const empty of ["", null, undefined, "PERFLINE:030:240:240:210:0:0:0:3500:1500"])
      expect(parsePerformance(empty)).toEqual({});
    // a type in lower case is the same type
    expect(Object.keys(parsePerformance("perfac:b738\n" + B738[1]))).toEqual(["B738"]);
  });
});

describe("perfCruiseTas", () => {
  it("the row at or below the altitude, in the standard atmosphere with compressibility", () => {
    // Mach 0.79 above FL300
    expect(perfCruiseTas(TABLE, "B738", 36000)).toBe(453);
    expect(perfCruiseTas(TABLE, "B738", 34000)).toBe(457);
    // the later B77W block: Mach 0.84 at FL380, 300 kt IAS at FL260
    expect(perfCruiseTas(TABLE, "B77W", 38000)).toBe(482);
    expect(perfCruiseTas(TABLE, "B77W", 26000)).toBe(438);
    expect(perfCruiseTas(TABLE, "b77w", "33000")).toBe(489);
    // 290 kt IAS at FL280 (the FL250 row)
    expect(perfCruiseTas(TABLE, "B738", 28000)).toBe(438);
    // under every row: the lowest one
    expect(perfCruiseTas(TABLE, "B738", 1000)).toBe(243);
    // nothing to say
    expect(perfCruiseTas(TABLE, "ZZZZ", 36000)).toBeNull();
    expect(perfCruiseTas(null, "B738", 36000)).toBeNull();
    expect(perfCruiseTas(undefined, "B738", 36000)).toBeNull();
    expect(perfCruiseTas(TABLE, "B738", "FL360")).toBeNull();
    // the formulas, against textbook values: Mach 1 at sea level, 250 kt at sea level
    expect(tasOfMach(1, 0)).toBeCloseTo(661.5, 0);
    expect(tasOfIas(250, 0)).toBeCloseTo(250, 0);
  });
});

describe("perfLinesFor", () => {
  it("the blocks of the types asked for that the table has, each once, in type order", () => {
    expect(perfLinesFor(TABLE, ["B77W", "b738", "B77W", "ZZZZ", ""])).toEqual([...B738, ...B77W]);
    expect(perfLinesFor(TABLE, [])).toEqual([]);
    expect(perfLinesFor(null, ["B738"])).toEqual([]);
  });
});

describe("filedTas, iasVariationOf, aircraftField", () => {
  it("the TAS filed: the aircraft's own, else the table at its cruise level, else 420", () => {
    const b738 = { type: "B738", cruiseAlt: 36000 };
    expect(filedTas({ ...b738, tas: 470 }, TABLE)).toBe(470);
    expect(filedTas({ ...b738, tas: "466.6" }, TABLE)).toBe(467);
    expect(filedTas({ ...b738, tas: 470 })).toBe(470);
    expect(filedTas(b738, TABLE)).toBe(453);
    expect(filedTas(b738)).toBe(420);
    expect(filedTas({ type: "ZZZZ", cruiseAlt: 36000 }, TABLE)).toBe(420);
    // a value that is no TAS is ignored
    for (const tas of ["", null, undefined, 0, 12, 1200, "fast", NaN])
      expect(filedTas({ ...b738, tas }, TABLE)).toBe(453);
    expect(filedTas(null)).toBe(420);
  });
  it("IASVARIATION: a whole number from 0 to 20, or no line", () => {
    expect(iasVariationOf(7.4)).toBe(7);
    expect(iasVariationOf("7")).toBe(7);
    expect(iasVariationOf(25)).toBe(20);
    expect(iasVariationOf(-3)).toBe(0);
    expect(iasVariationOf(0)).toBe(0);
    for (const v of ["", null, undefined, "abc", true, false, NaN])
      expect(iasVariationOf(v)).toBeNull();
  });
  it("the aircraft field: ICAO form only for a literal true, the wake category from Doc 8643", () => {
    expect(aircraftField("B738", true)).toBe("B738/M-SDE3FGHIJ1RWY/LB1");
    expect(aircraftField("B77W", true)).toBe("B77W/H-SDE3FGHIJ1RWY/LB1");
    expect(aircraftField("A400", true)).toBe("A400/H-SDE3FGHIJ1RWY/LB1");
    expect(aircraftField("A339", true)).toBe("A339/H-SDE3FGHIJ1RWY/LB1");
    expect(aircraftField("A388", true)).toBe("A388/J-SDE3FGHIJ1RWY/LB1");
    // a type the wake table does not know, or a light one it does not list: M
    expect(aircraftField("E55P", true)).toBe("E55P/M-SDE3FGHIJ1RWY/LB1");
    expect(aircraftField("ZZZZ", true)).toBe("ZZZZ/M-SDE3FGHIJ1RWY/LB1");
    for (const off of [false, undefined, null, "", "L", "true", 1])
      expect(aircraftField("B738", off)).toBe("B738");
  });
});

describe("generateSweatbox — the speed block", () => {
  it("asked for nothing, the file is the one 7.14.0 wrote", () => {
    for (const opts of [
      { perf: null, iasVariation: null, icaoEquipment: false },
      { perf: {}, iasVariation: "", icaoEquipment: "L" },
      { perf: undefined, iasVariation: undefined, icaoEquipment: undefined },
    ])
      expect(gen(opts)).toBe(LEGACY);
    expect(LEGACY).toContain(":B77W:420:");
    expect(LEGACY).not.toMatch(/PERFAC|PERFLINE|IASVARIATION/);
  });
  it("the blocks of the types flown after AIRPORT_ALT, and each flight plan's TAS", () => {
    const sc = {
      ...SC,
      aircraft: [...AC, { ...AC[1], callsign: "ZZZ4", type: "ZZZZ" }],
    };
    const legacy = gen({}, sc);
    const file = gen({ perf: TABLE }, sc);
    const lines = file.split("\n");
    expect(lines.slice(0, 4)).toEqual(["PSEUDOPILOT:ALL", "", "AIRPORT_ALT:0.0", ""]);
    expect(lines.slice(4, 4 + B738.length + B77W.length)).toEqual([...B738, ...B77W]);
    // a blank after the blocks, then the blank that ends the ILS / holding part
    expect(lines.slice(4 + B738.length + B77W.length, 6 + B738.length + B77W.length)).toEqual([
      "",
      "",
    ]);
    // no block for R44 (not flown) nor ZZZZ (not in the table)
    expect(file).not.toContain("PERFAC:R44");
    expect(file).not.toContain("PERFAC:ZZZZ");
    expect(fpOf(file).map((l) => l.split(":")[4])).toEqual(["482", "453", "489", "420"]);
    // with the blocks and the TAS put back, the 7.14.0 file
    const stripped = lines
      .filter((l, i) => !(i >= 4 && i < 5 + B738.length + B77W.length))
      .map((l) => (l.startsWith("$FP") ? l.replace(/^((?:[^:]*:){4})\d+:/, "$1420:") : l))
      .join("\n");
    expect(stripped).toBe(legacy);
  });
  it("an aircraft's own TAS wins, with a table and without", () => {
    const sc = { ...SC, aircraft: [{ ...AC[0], tas: 505 }, AC[1], AC[2]] };
    expect(fpOf(gen({ perf: TABLE }, sc)).map((l) => l.split(":")[4])).toEqual([
      "505",
      "453",
      "489",
    ]);
    expect(fpOf(gen({}, sc)).map((l) => l.split(":")[4])).toEqual(["505", "420", "420"]);
  });
  it("IASVARIATION after REQALT, before INITIALPSEUDOPILOT, in every aircraft block", () => {
    const file = gen({ iasVariation: 0 });
    const aircraftBlocks = (f: string) =>
      f.split("\n\nPSEUDOPILOT:ALL\n").filter((b) => b.startsWith("@N:"));
    const blocks = aircraftBlocks(file);
    expect(blocks).toHaveLength(3);
    for (const b of blocks) {
      const ls = b.trim().split("\n");
      expect(ls.slice(-2)).toEqual(["IASVARIATION:0", "INITIALPSEUDOPILOT:LFEE_CTR"]);
    }
    expect(blocks[1]).toContain("REQALT:BRAVO:24000\nIASVARIATION:0");
    // no pseudo-pilot: the last line of the block
    const noPP = generateSweatbox(SC, [], { iasVariation: "25" });
    expect(aircraftBlocks(noPP)).toHaveLength(3);
    for (const b of aircraftBlocks(noPP))
      expect(b.trim().split("\n").slice(-1)).toEqual(["IASVARIATION:20"]);
    // with those lines taken out, the 7.14.0 file
    expect(
      file
        .split("\n")
        .filter((l) => !l.startsWith("IASVARIATION:"))
        .join("\n"),
    ).toBe(LEGACY);
  });
  it("every type in ICAO form, when asked", () => {
    const file = gen({ icaoEquipment: true });
    expect(fpOf(file).map((l) => l.split(":")[3])).toEqual([
      "B77W/H-SDE3FGHIJ1RWY/LB1",
      "B738/M-SDE3FGHIJ1RWY/LB1",
      "B77W/H-SDE3FGHIJ1RWY/LB1",
    ]);
    expect(file.replace(/\/[LMHJ]-SDE3FGHIJ1RWY\/LB1:/g, ":")).toBe(LEGACY);
  });
  it("PREVIEW reads the file with all four, and CHECKS takes the ICAO form", () => {
    const file = gen({ perf: TABLE, iasVariation: 0, icaoEquipment: true });
    const scn = parseScenario(file);
    expect(scn.aircraft).toHaveLength(3);
    expect(scn.aircraft.map((a: any) => a.type)).toEqual(["B77W", "B738", "B77W"]);
    expect(scn.aircraft.map((a: any) => a.acftField)).toEqual([
      "B77W/H-SDE3FGHIJ1RWY/LB1",
      "B738/M-SDE3FGHIJ1RWY/LB1",
      "B77W/H-SDE3FGHIJ1RWY/LB1",
    ]);
    expect(scn.aircraft.map((a: any) => a.filedTas)).toEqual([482, 453, 489]);
    expect(scn.aircraft.every((a: any) => a.pseudo === "LFEE_CTR")).toBe(true);
    expect(scn.aircraft[1].reqAlt).toEqual({ fix: "BRAVO", alt: 24000 });
    const equipment = (text: string) => {
      const s = parseScenario(text);
      const routes = s.aircraft.map((a: any) => resolveRoute(a, null as any, s));
      return lint(s, null, routes).filter((i: any) => /^Equipment suffix/.test(i.msg));
    };
    expect(equipment(file)).toEqual([]);
    expect(equipment(file.replace(/\/[LMHJ]-SDE3FGHIJ1RWY\/LB1:/g, "/L:"))).toEqual([]);
    const lb1 = equipment(file.replace(/\/[LMHJ]-SDE3FGHIJ1RWY\/LB1:/g, "/LB1:"));
    expect(lb1).toHaveLength(3);
    expect(lb1[0].level).toBe("warn");
  });
});
