// PORT-ONLY tests for the scenario preview engine. Nothing here touches the
// generators; tests/fixtures is read, never written.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  parseCoord,
  decodeHeading,
  parseScenario,
  resolveRoute,
  simulate,
  probeConflicts,
  lint,
  emptyNav,
  addFix,
  distNM,
  bearing,
  destPoint,
} from "../src/sim/engine";
import { navFromDeck } from "../src/sim/navFromDeck";
import { generateSweatbox } from "../src/core/generateSweatbox";
import { defaultScenario, emptyAc } from "../src/core/model";
import { parseSectorFile } from "../src/parsers/sct";

const FIX = join(__dirname, "fixtures");

// ---------------------------------------------------------------- 1 ----
describe("coordinates and heading", () => {
  it("parses EuroScope DMS and decimal coordinates", () => {
    expect(parseCoord("N049.00.35.000")).toBeCloseTo(49 + 35 / 3600, 9);
    expect(parseCoord("W002.30.00.000")).toBeCloseTo(-2.5, 9);
    expect(parseCoord("49.0266380")).toBeCloseTo(49.026638, 9);
    expect(parseCoord("")).toBeNaN();
  });

  it("decodes the serializer's heading encoding to within 0.2°", () => {
    for (const h of [0, 90, 197, 219, 267, 359])
      expect(Math.abs(decodeHeading(Math.round(h * 2.88) * 4) - h)).toBeLessThan(0.2);
  });
});

// ---------------------------------------------------------------- 2 ----
describe("the six golden fixtures parse", () => {
  const CASES: [string, number][] = [
    ["c1-enroute-mach", 23],
    ["s1-ground-lfbo", 10],
    ["s3-custom-arrivals", 3],
    ["s3-departures-natural", 3],
    ["s3-pool-routecontains", 2],
    ["serializer-manual", 2],
  ];
  for (const [name, n] of CASES)
    it(`${name}: ${n} aircraft, each with a position, a heading and a flight plan`, () => {
      const scn = parseScenario(readFileSync(join(FIX, `${name}.scn`), "utf8"));
      expect(scn.aircraft).toHaveLength(n);
      for (const a of scn.aircraft) {
        expect(Number.isFinite(a.lat) && Number.isFinite(a.lon)).toBe(true);
        expect(Number.isFinite(a.hdg)).toBe(true);
        expect(a.hasFp).toBe(true);
      }
    });
});

// ---------------------------------------------------------------- 3 ----
describe("round trip through the real serializer", () => {
  it("callsign, type, ends, altitude, start, REQALT, pseudo-pilot, route and heading survive", () => {
    const wpts = [
      { name: "ALPHA", lat: 44.5, lon: 1.0, type: "FIXES" },
      { name: "BRAVO", lat: 44.0, lon: 1.6, type: "FIXES" },
      { name: "CHARL", lat: 45.2, lon: 0.4, type: "FIXES" },
    ];
    const sc: any = defaultScenario();
    sc.controllers = [{ callsign: "LFBO_APP", freq: "121.100" }];
    sc.aircraft = [
      {
        ...emptyAc(),
        callsign: "AFR123",
        type: "A320",
        origin: "LFPG",
        dest: "LFBO",
        lat: 45.0,
        lon: 0.5,
        alt: 18000,
        spawnWaypoint: "",
        simRoute: "ALPHA BRAVO",
        fpRoute: "ALPHA BRAVO",
        start: "7",
        reqAltWpt: "BRAVO",
        reqAltVal: "9000",
      },
      {
        ...emptyAc(),
        callsign: "EZY45",
        type: "B738",
        origin: "LFBO",
        dest: "LFPO",
        lat: 44.6,
        lon: 0.9,
        alt: 12000,
        spawnWaypoint: "",
        simRoute: "CHARL",
        fpRoute: "CHARL",
      },
    ];
    const scn = parseScenario(generateSweatbox(sc, wpts, { initPseudoPilot: "LFBO_APP" }));
    expect(scn.aircraft).toHaveLength(2);
    const [a, b] = scn.aircraft;
    expect([a.callsign, a.type, a.origin, a.dest, a.alt, a.start]).toEqual([
      "AFR123",
      "A320",
      "LFPG",
      "LFBO",
      18000,
      7,
    ]);
    expect(a.reqAlt).toEqual({ fix: "BRAVO", alt: 9000 });
    expect(a.pseudo).toBe("LFBO_APP");
    expect(a.ppAll).toBe(true);
    expect(a.routeTokens.map((t: any) => t.name)).toEqual(["ALPHA", "BRAVO"]);
    expect(Math.abs(a.hdg - bearing(45.0, 0.5, 44.5, 1.0))).toBeLessThan(1);
    expect([b.callsign, b.type, b.start, b.reqAlt]).toEqual(["EZY45", "B738", 0, null]);
    expect(Math.abs(b.hdg - bearing(44.6, 0.9, 45.2, 0.4))).toBeLessThan(1);
  });
});

// ---------------------------------------------------------------- 4 ----
const tokens = (s: string) =>
  s
    .split(/\s+/)
    .filter(Boolean)
    .map((name) => ({ name, alt: null }));

describe("resolveRoute", () => {
  it("takes the nearest of two same-name fixes and reports the pair", () => {
    const nav = emptyNav();
    addFix(nav, "DUPE", 45.0, 1.0, "fix");
    addFix(nav, "DUPE", 50.0, 1.0, "fix"); // 300 NM north
    const r = resolveRoute({ lat: 44.8, lon: 1.0, routeTokens: tokens("DUPE") }, nav);
    expect(r.pts).toEqual([{ name: "DUPE", lat: 45.0, lon: 1.0, alt: null }]);
    expect(r.dupes).toEqual([{ name: "DUPE", count: 2, spread: 300 }]);
  });

  it("skips airways when no airway data is loaded, and flies direct", () => {
    const nav = emptyNav();
    addFix(nav, "ASH", 45, 0, "vor");
    addFix(nav, "NEVOL", 46, 0, "fix");
    const r = resolveRoute({ lat: 44.5, lon: 0, routeTokens: tokens("ASH UN858 NEVOL") }, nav);
    expect(r.pts.map((p: any) => p.name)).toEqual(["ASH", "NEVOL"]);
    expect(r.unresolved).toEqual([]);
    expect(r.skipped).toEqual([{ name: "UN858", why: "no airway data loaded" }]);
  });

  it("never takes terminal fixes such as PG501 BO602 FF32L for airways", () => {
    const r = resolveRoute(
      { lat: 44.5, lon: 0, routeTokens: tokens("PG501 BO602 FF32L") },
      emptyNav(),
    );
    expect(r.unresolved.map((u: any) => u.name)).toEqual(["PG501", "BO602", "FF32L"]);
    expect(r.skipped).toEqual([]);
  });

  it("accepts an airport as the last token and expands a STAR", () => {
    const nav = emptyNav();
    addFix(nav, "ALPHA", 44.5, 1.0, "fix");
    addFix(nav, "BRAVO", 44.0, 1.3, "fix");
    nav.airports.set("LFBO", { lat: 43.63, lon: 1.37 });
    nav.procs.set("ALP1A", [
      { type: "STAR", icao: "LFBO", rwy: "14R", name: "ALP1A", points: ["ALPHA", "BRAVO"] },
    ]);
    const ac = { lat: 45, lon: 0.8, dest: "LFBO", routeTokens: tokens("ALP1A LFBO") };
    const r = resolveRoute(ac, nav);
    expect(r.pts.map((p: any) => [p.name, p.via || "", !!p.airport])).toEqual([
      ["ALPHA", "ALP1A", false],
      ["BRAVO", "ALP1A", false],
      ["LFBO", "", true],
    ]);
    expect(r.unresolved).toEqual([]);
  });
});

// ---------------------------------------------------------------- 5 ----
// Spawn heading north; 30 NM north to P1, then a 90° turn east: 30 NM to P2,
// 30 NM more to P3 — 90 NM in all.
const lonNM = (lat: number) => 1 / (60 * Math.cos((lat * Math.PI) / 180));
const P1 = { name: "P1", lat: 45.5, lon: 0, alt: null };
const P2 = { name: "P2", lat: 45.5, lon: 30 * lonNM(45.5), alt: null };
const P3 = { name: "P3", lat: 45.5, lon: 60 * lonNM(45.5), alt: null };
const flyer = (o: any = {}) => ({
  lat: 45.0,
  lon: 0,
  alt: 10000,
  hdg: 0,
  type: "A320",
  filedTas: 0,
  start: 0,
  ...o,
});

describe("simulate", () => {
  it("flies the route with a fly-by turn and ends at the last fix", () => {
    const ac = flyer();
    const tr = simulate(ac, { pts: [P1, P2, P3] }, { dt: 2 });
    expect(tr.endStep).toBeGreaterThan(0);
    for (const arr of [tr.lat!, tr.lon!, tr.alt!, tr.hdg!, tr.gs!])
      expect(Array.from(arr).every(Number.isFinite)).toBe(true);
    const k = tr.endStep;
    expect(distNM(tr.lat![k], tr.lon![k], P3.lat, P3.lon)).toBeLessThan(7);
    const flown = k * tr.dt,
      expected = (90 / tr.gs![0]) * 3600;
    expect(Math.abs(flown - expected) / expected).toBeLessThan(0.2);
  });

  it("with REQALT, passes the fix within 600 ft of the cleared level", () => {
    const ac = flyer({ reqAlt: { fix: "P2", alt: 6000 } });
    const tr = simulate(ac, { pts: [P1, P2, P3] }, { dt: 2 });
    const k = Array.from(tr.wp!).findIndex((w) => w >= 2); // the step P2 is passed
    expect(k).toBeGreaterThan(0);
    expect(Math.abs(tr.alt![k] - 6000)).toBeLessThan(600);
  });
});

// ---------------------------------------------------------------- 6 ----
describe("probeConflicts", () => {
  it("two aircraft 18 s apart on one route lose 3 NM once; 1000 ft apart, never", () => {
    const route = { pts: [P1, P2, P3] };
    const lead = simulate(flyer(), route, { dt: 2 });
    const trail = simulate(flyer({ start: 0.3 }), route, { dt: 2 });
    expect(probeConflicts([lead, trail], { latSep: 3, vertSep: 1000 })).toHaveLength(1);
    const above = simulate(flyer({ start: 0.3, alt: 11000 }), route, { dt: 2 });
    expect(probeConflicts([lead, above], { latSep: 3, vertSep: 1000 })).toHaveLength(0);
  });
});

// ---------------------------------------------------------------- 7 ----
// A clean block: the aircraft spawns 30 NM west of ALPHA heading for it
// (090°, encoded round(90 × 2.88) × 4 = 1036), then flies ALPHA BRAVO.
const W = (n: number, lat = 45) => -n * lonNM(lat);
const lintNav = () => {
  const nav = emptyNav();
  addFix(nav, "ALPHA", 45, 0, "fix");
  addFix(nav, "BRAVO", 45, 30 * lonNM(45), "fix");
  return nav;
};
const block = (o: any = {}) => {
  const lat = o.lat ?? 45,
    lon = o.lon ?? W(30);
  return [
    o.head ?? "",
    "CONTROLLER:LFBO_APP:121.100",
    "",
    "PSEUDOPILOT:ALL",
    `@N:AFR1:${o.sqk ?? "1000"}:1:${lat.toFixed(7)}:${lon.toFixed(7)}:${o.alt ?? 18000}:${o.f8 ?? "0"}:${o.f9 ?? "1036"}:0`,
    `$FPAFR1:*A:I:${o.acft ?? "A320"}:420:LFPG:0000:0000:35000:LFBO:00:00:0:0::/v/:${o.route ?? "ALPHA BRAVO"}`,
    `$ROUTE:${o.route ?? "ALPHA BRAVO"}`,
    "DELAY:3:7",
    ...(o.reqalt ? [`REQALT:${o.reqalt}`] : []),
    ...(o.noPseudo ? [] : ["INITIALPSEUDOPILOT:LFBO_APP"]),
  ].join("\n");
};
const issues = (o: any = {}, nav = lintNav()) => {
  const scn = parseScenario(block(o));
  const routes = scn.aircraft.map((a: any) => resolveRoute(a, nav, scn));
  return lint(scn, nav, routes).filter((i: any) => i.level !== "info");
};

describe("lint", () => {
  it("a clean block raises nothing above info", () => {
    expect(issues()).toEqual([]);
  });

  const RULES: [string, any, string, RegExp, (() => any)?][] = [
    ["an unresolved token", { route: "ALPHA ZULUX BRAVO" }, "error", /^Route token ZULUX/],
    [
      "several distant definitions of one name",
      {},
      "warn",
      /^ALPHA has 2 definitions up to \d+ NM apart/,
      () => {
        const nav = lintNav();
        addFix(nav, "ALPHA", 50, 0, "fix");
        return nav;
      },
    ],
    [
      "a spawn within 1 NM of a route point",
      { lon: W(0.5) },
      "error",
      /^Spawns 0\.5 NM from ALPHA/,
    ],
    [
      "a heading field that is not a valid encoding",
      { f9: "1037" },
      "error",
      /^Heading field \(9\) is 1037/,
    ],
    [
      "a spawn heading more than 30° off the first leg",
      { f9: "2072" },
      "warn",
      /^Spawn heading 180°/,
    ],
    ["fields 8 and 10 not 0", { f8: "1" }, "warn", /^Fields 8 and 10/],
    ["squawk 0000", { sqk: "0000" }, "warn", /^Squawk 0000/],
    [
      "an equipment suffix longer than one letter",
      { acft: "A320/LB1" },
      "warn",
      /^Equipment suffix "LB1"/,
    ],
    ["a missing INITIALPSEUDOPILOT", { noPseudo: true }, "warn", /^No INITIALPSEUDOPILOT line/],
    ["a REQALT fix not on the route", { reqalt: "ZULU:5000" }, "warn", /^REQALT fix ZULU/],
    [
      "a spawn below field elevation + 1000 ft near an ILS threshold",
      {
        alt: 1200,
        head: `AIRPORT_ALT:500.0\nILS09:45.0000000:${W(31).toFixed(7)}:45.0000000:${W(29).toFixed(7)}`,
      },
      "warn",
      /^Spawns at 1200 ft near the field/,
    ],
  ];
  for (const [name, o, level, re, nav] of RULES)
    it(`${name} raises exactly that rule`, () => {
      const got = issues(o, nav ? nav() : lintNav());
      expect(got.map((i: any) => i.msg)).toHaveLength(1);
      expect(got[0].level).toBe(level);
      expect(got[0].msg).toMatch(re);
    });
});

// ---------------------------------------------------------------- 8 ----
describe("navFromDeck", () => {
  it("maps the deck's parseSectorFile output to the same names and coordinates", () => {
    const sct = [
      "[AIRPORT]",
      "LFBO 118.100 N043.37.44.000 E001.22.04.000 D",
      "[VOR]",
      "TOU 117.700 N043.40.48.000 E001.18.36.000",
      "[NDB]",
      "TBO 415.000 N043.33.00.000 E001.25.00.000",
      "[FIXES]",
      "OKIPA N044.00.00.000 E000.00.00.000",
      "BALAN N045.00.00.000 W000.30.00.000",
      "[RUNWAY]",
      "14R 32L 143 323 N043.38.40.000 E001.20.50.000 N043.37.00.000 E001.22.40.000 LFBO",
    ].join("\n");
    const d = parseSectorFile(sct);
    const nav = navFromDeck(d.waypoints, d.airports, d.runways, [
      { airport: "LFBO", runway: "14R", name: "okip1a", waypoints: ["okipa", "tou"] },
    ]);
    expect([...nav.fixes.keys()].sort()).toEqual(["BALAN", "OKIPA", "TBO", "TOU"]);
    for (const w of d.waypoints) {
      const [f] = nav.fixes.get(w.name)!;
      expect([f.lat, f.lon, f.kind]).toEqual([w.lat, w.lon, w.type.toLowerCase()]);
    }
    expect(nav.counts.fix).toBe(4);
    expect(nav.airports.get("LFBO")).toEqual({ lat: d.airports[0].lat, lon: d.airports[0].lon });
    expect(nav.runways).toEqual([
      {
        a: "14R",
        b: "32L",
        hdgA: 143,
        hdgB: 323,
        latA: d.runways[0].lat1,
        lonA: d.runways[0].lon1,
        latB: d.runways[0].lat2,
        lonB: d.runways[0].lon2,
        icao: "LFBO",
      },
    ]);
    expect(nav.procs.get("OKIP1A")).toEqual([
      { type: "STAR", icao: "LFBO", rwy: "14R", name: "OKIP1A", points: ["OKIPA", "TOU"] },
    ]);
  });
});

// destPoint is part of the port surface the tray draws with.
describe("destPoint", () => {
  it("is the inverse of distance and bearing", () => {
    const [la, lo] = destPoint(45, 0, 90, 30);
    expect(distNM(45, 0, la, lo)).toBeCloseTo(30, 6);
    expect(bearing(45, 0, la, lo)).toBeCloseTo(90, 0);
  });
});

// ------------------------------------------------- section 5, each pinned ----
// Behaviours section 5 lists that items 1–8 above do not reach on their own.
import { loadSeries, onRouteEnd } from "../src/sim/engine";

describe("resolveRoute — nearest to the previous point, not the first defined", () => {
  it("the near definition wins even when the far one comes first", () => {
    const nav = emptyNav();
    addFix(nav, "DUPE", 50.0, 1.0, "fix"); // far, defined first
    addFix(nav, "DUPE", 45.0, 1.0, "fix");
    const r = resolveRoute({ lat: 44.8, lon: 1.0, routeTokens: tokens("DUPE") }, nav);
    expect([r.pts[0].lat, r.dupes[0].spread]).toEqual([45.0, 300]);
  });

  it("measures from the previous route point, not the spawn", () => {
    const nav = emptyNav();
    addFix(nav, "NEAR", 49.8, 1.0, "fix");
    addFix(nav, "DUPE", 45.0, 1.0, "fix"); // nearer the spawn
    addFix(nav, "DUPE", 50.0, 1.0, "fix"); // nearer NEAR
    const r = resolveRoute({ lat: 44.8, lon: 1.0, routeTokens: tokens("NEAR DUPE") }, nav);
    expect(r.pts.map((p: any) => p.lat)).toEqual([49.8, 50.0]);
  });

  it("skips non-U airway designators too (T163, A34)", () => {
    const nav = emptyNav();
    addFix(nav, "ASH", 45, 0, "vor");
    addFix(nav, "NEVOL", 46, 0, "fix");
    const r = resolveRoute(
      { lat: 44.5, lon: 0, routeTokens: tokens("ASH UN858 T163 A34 NEVOL") },
      nav,
    );
    expect(r.pts.map((p: any) => p.name)).toEqual(["ASH", "NEVOL"]);
    expect(r.unresolved).toEqual([]);
    expect(r.skipped.map((s: any) => s.name)).toEqual(["UN858", "T163", "A34"]);
  });
});

describe("parseScenario — the route is the last $FP field when $ROUTE is absent", () => {
  it("takes the tokens, speed/level suffix levels included, from the flight plan", () => {
    const scn = parseScenario(
      [
        "@N:AFR1:1000:1:45.0:0.0:18000:0:1036:0",
        "$FPAFR1:*A:I:A320:420:LFPG:0000:0000:35000:LFBO:00:00:0:0::/v/:ALPHA DCT BRAVO/N0450F240",
      ].join("\n"),
    );
    const a = scn.aircraft[0];
    expect(a.routeFromFp).toBe(true);
    expect(a.routeTokens).toEqual([
      { name: "ALPHA", alt: null },
      { name: "BRAVO", alt: null }, // "N0450F240" is not a number: no level
    ]);
  });
});

describe("simulate — FIX/altitude constraints and five minutes straight on", () => {
  it("a level written on a route point is met there without REQALT", () => {
    const P2alt = { ...P2, alt: 6000 };
    const tr = simulate(flyer(), { pts: [P1, P2alt, P3] }, { dt: 2 });
    const k = Array.from(tr.wp!).findIndex((w) => w >= 2);
    expect(Math.abs(tr.alt![k] - 6000)).toBeLessThan(600);
  });

  it("flies straight on for five minutes after the last fix, then stops", () => {
    const tr = simulate(flyer(), { pts: [P1, P2, P3] }, { dt: 2 });
    const after = tr.n - 1 - tr.endStep; // steps after the last fix
    expect(after).toBeGreaterThanOrEqual(150);
    expect(after).toBeLessThanOrEqual(152);
    const k = tr.endStep;
    expect(tr.hdg![tr.n - 1]).toBeCloseTo(tr.hdg![k + 2], 0); // no more turning
  });
});

describe("only traffic still on its route counts", () => {
  it("probeConflicts ignores a loss that happens only after one track left its route", () => {
    // A (A320) reaches its only fix 6 NM ahead, then flies on, off-route; B, a
    // DR40 (piston), sits 18 NM ahead on the same line. A catches B only
    // off-route. (Not a C172: the engine's heavy pattern C17 — the C-17 —
    // also matches C172, a quirk of the ported table reported to Pierre.)
    const A = simulate(flyer(), { pts: [{ name: "Q", lat: 45.1, lon: 0, alt: null }] }, { dt: 2 });
    const B = simulate(
      flyer({ lat: 45.3, type: "DR40" }),
      { pts: [{ name: "FAR", lat: 47, lon: 0, alt: null }] },
      { dt: 2 },
    );
    expect(probeConflicts([A, B], { latSep: 5, vertSep: 1000 })).toHaveLength(0);
    // Control: the same A kept on a route through B's line does lose 5 NM.
    const A2 = simulate(flyer(), { pts: [{ name: "FAR", lat: 47, lon: 0, alt: null }] }, { dt: 2 });
    expect(probeConflicts([A2, B], { latSep: 5, vertSep: 1000 }).length).toBeGreaterThan(0);
  });

  it("loadSeries counts a track up to the end of its route only", () => {
    const tr: any = { t0: 0, dt: 2, n: 300, endStep: 60 }; // on route until 120 s
    expect(onRouteEnd(tr)).toBe(120);
    expect(loadSeries([tr], 600, 60)).toEqual([1, 1, 1, 0, 0, 0, 0, 0, 0, 0]);
  });
});

describe("lint — the other side of each rule", () => {
  it("a heading field above 4148 is an error even when it is a multiple of 4", () => {
    const got = issues({ f9: "4152" });
    expect(got.map((i: any) => i.msg)).toContainEqual(
      expect.stringMatching(/^Heading field \(9\) is 4152/),
    );
  });
  it("field 10 not 0 is caught as well as field 8", () => {
    const scn = parseScenario(block().replace(":1036:0", ":1036:1"));
    const routes = scn.aircraft.map((a: any) => resolveRoute(a, lintNav(), scn));
    const got = lint(scn, lintNav(), routes).filter((i: any) => i.level !== "info");
    expect(got.map((i: any) => i.msg)).toEqual([expect.stringMatching(/^Fields 8 and 10/)]);
  });
  it("a spawn within 1 NM of the second route point is an error", () => {
    // Just short of BRAVO, heading back to ALPHA (270°: round(270 × 2.88) × 4).
    const got = issues({ lon: 30 * lonNM(45) - 0.5 * lonNM(45), f9: "3112" });
    expect(got.map((i: any) => i.msg)).toEqual([
      expect.stringMatching(/^Spawns 0\.5 NM from BRAVO/),
    ]);
  });
  it("a two-letter equipment suffix is a warning", () => {
    expect(issues({ acft: "A320/LB" }).map((i: any) => i.msg)).toEqual([
      expect.stringMatching(/^Equipment suffix "LB"/),
    ]);
  });
  it("just inside each threshold raises nothing", () => {
    expect(issues({ lon: W(1.2) })).toEqual([]); // 1.2 NM from ALPHA
    expect(issues({ f9: String(Math.round(115 * 2.88) * 4) })).toEqual([]); // 25° off
    expect(issues({ acft: "A320/L" })).toEqual([]);
  });
});
