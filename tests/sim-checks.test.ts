// PORT-ONLY tests for what the PREVIEW tray adds around the ported engine:
// the grouped CHECKS rows (src/sim/checks.ts) and the map unit taken from the
// session's own ICAO. Nothing here touches the generators.
import { describe, it, expect } from "vitest";
import {
  emptyNav,
  addFix,
  parseScenario,
  resolveRoute,
  lint,
  bearing,
  angDiff,
  distNM,
} from "../src/sim/engine";
import { checks, splitUnresolved } from "../src/sim/checks";
import { autoUnit, buildUnits } from "../src/sim/cofrance";
import { deriveExportSettings, seedFromName } from "../src/core/exportSettings";
import { generateSweatbox } from "../src/core/generateSweatbox";
import { emptyAc } from "../src/core/model";
import { destinationPoint } from "../src/core/geo";

// ALPHA, BRAVO and CHARL are in the "sector file"; everything else is not.
const nav = () => {
  const n = emptyNav();
  addFix(n, "ALPHA", 45, 0, "fix");
  addFix(n, "BRAVO", 45, 0.7, "fix");
  addFix(n, "CHARL", 45, 1.4, "fix");
  return n;
};
// One aircraft block. The default flight EGLL → LIRF leaves the file.
const block = (cs: string, route: string, o: any = {}) =>
  [
    "PSEUDOPILOT:ALL",
    `@N:${cs}:1000:1:${o.pos || "45.0000000:-0.7000000"}:35000:0:${o.hdg || 1036}:0`,
    `$FP${cs}:*A:I:A320:450:${o.from || "EGLL"}:0000:0000:35000:${o.to ?? "LIRF"}:00:00:0:0::/v/:${route}`,
    `$ROUTE:${route}`,
    "DELAY:3:7",
    "INITIALPSEUDOPILOT:LFEE_CTR",
    o.extra || "",
  ].join("\n");
const scenario = (route: string, o: any = {}) =>
  parseScenario(["CONTROLLER:LFEE_CTR:133.005", block("AFR1", route, o)].join("\n"));
const run = (scn: any, n: any) => {
  const routes = scn.aircraft.map((a: any) => resolveRoute(a, n, scn));
  return { scn, routes, rows: checks(scn, n, routes), raw: lint(scn, n, routes) };
};
const rowsFor = (route: string, n: any = nav(), o: any = {}) => run(scenario(route, o), n);
const shown = (rows: any[]) => rows.map((r) => `${r.level}: ${r.msg}`);
const names = (l: any[]) => l.map((u: any) => u.name);
const split = (route: string, n: any = nav(), o: any = {}, withNav = true) => {
  const { scn, routes } = rowsFor(route, n, o);
  const s = splitUnresolved(scn.aircraft[0], routes[0], withNav ? n : undefined);
  return { head: names(s.head), tail: names(s.tail) };
};

describe("splitUnresolved — faults, and the tail after the last point that resolves", () => {
  it("splits on the last point the sector file knows", () => {
    expect(split("ALPHA XXXXA BRAVO CHARL YYYYA ZZZZA")).toEqual({
      head: ["XXXXA"],
      tail: ["YYYYA", "ZZZZA"],
    });
  });

  it("airways and speed/level groups between tail points do not end the tail", () => {
    expect(split("ALPHA BRAVO YYYYA UN858 ZZZZA N0450F350 WWWWA L12")).toEqual({
      head: [],
      tail: ["YYYYA", "ZZZZA", "WWWWA"],
    });
  });

  it("nor does a token the engine passes over without a point", () => {
    const n = nav();
    // An airport that is not the last token; a STAR none of whose points is known.
    n.airports.set("LSGG", { lat: 46.238, lon: 6.109 });
    n.procs.set("KELUK1A", [
      { type: "STAR", icao: "LIRF", rwy: "16L", name: "KELUK1A", points: ["QQQQA", "RRRRA"] },
    ]);
    expect(split("ALPHA BRAVO YYYYA LSGG ZZZZA", n)).toEqual({
      head: [],
      tail: ["YYYYA", "ZZZZA"],
    });
    expect(split("ALPHA BRAVO YYYYA KELUK1A ZZZZA", n)).toEqual({
      head: [],
      tail: ["YYYYA", "ZZZZA"],
    });
  });

  it("a STAR that does put points on the route ends the tail", () => {
    const n = nav();
    n.procs.set("CHARL1A", [
      { type: "STAR", icao: "LIRF", rwy: "16L", name: "CHARL1A", points: ["CHARL"] },
    ]);
    expect(split("ALPHA XXXXA CHARL1A YYYYA", n)).toEqual({ head: ["XXXXA"], tail: ["YYYYA"] });
  });

  it("a name that fails mid-route and again at the end is split by position", () => {
    expect(split("ALPHA YYYYA BRAVO YYYYA")).toEqual({ head: ["YYYYA"], tail: ["YYYYA"] });
  });

  it("a fully resolved route has neither", () => {
    expect(split("ALPHA BRAVO CHARL")).toEqual({ head: [], tail: [] });
  });

  it("a flight that lands inside the sector file has no tail: all of it is fault", () => {
    const n = nav();
    n.airports.set("LFPG", { lat: 49.0097, lon: 2.5478 });
    // The same route: beyond the file on the way to LIRF, a fault on the way to LFPG.
    expect(split("ALPHA BRAVO CHARX", n)).toEqual({ head: [], tail: ["CHARX"] });
    expect(split("ALPHA BRAVO CHARX", n, { to: "LFPG" })).toEqual({ head: ["CHARX"], tail: [] });
    expect(split("ALPHA BRAVO CHARX", n, { to: "lfpg" })).toEqual({ head: ["CHARX"], tail: [] });
    // Without the navdata nothing is known about the destination.
    expect(split("ALPHA BRAVO CHARX", n, { to: "LFPG" }, false)).toEqual({
      head: [],
      tail: ["CHARX"],
    });
    // No destination at all: nothing says it stays inside.
    expect(split("ALPHA BRAVO CHARX", n, { to: "" })).toEqual({ head: [], tail: ["CHARX"] });
  });

  it("a route with no resolved point is all tail, wherever it lands", () => {
    const n = nav();
    n.airports.set("LFPG", { lat: 49.0097, lon: 2.5478 });
    expect(split("XXXXA LFPG ZZZZA", n, { to: "LFPG" })).toEqual({
      head: [],
      tail: ["XXXXA", "ZZZZA"],
    });
  });
});

describe("checks — the tray's CHECKS rows", () => {
  it("groups a route's tail beyond the sector file into ONE note naming the last known point", () => {
    const { rows, raw } = rowsFor(
      "ALPHA BRAVO CHARL SRN KALIK EMBOS MAREL ROSKI MEDAL MARON EKOLA L12 GZO",
    );
    expect(raw.filter((r: any) => r.level === "error")).toHaveLength(9); // the engine: one each
    expect(shown(rows).filter((r) => !/^info: Airway/.test(r))).toEqual([
      "info: 9 points after CHARL are not in the sector file, on the way to LIRF: SRN KALIK EMBOS MAREL ROSKI MEDAL +3.",
    ]);
  });

  it("names every point up to six, and counts the rest from the seventh", () => {
    const six = rowsFor("ALPHA AAAAA BBBBA CCCCA DDDDA EEEEA FFFFA").rows;
    expect(shown(six)).toEqual([
      "info: 6 points after ALPHA are not in the sector file, on the way to LIRF: AAAAA BBBBA CCCCA DDDDA EEEEA FFFFA.",
    ]);
    const seven = rowsFor("ALPHA AAAAA BBBBA CCCCA DDDDA EEEEA FFFFA GGGGA").rows;
    expect(shown(seven)).toEqual([
      "info: 7 points after ALPHA are not in the sector file, on the way to LIRF: AAAAA BBBBA CCCCA DDDDA EEEEA FFFFA +1.",
    ]);
  });

  it("keeps a point that fails between two known ones as an error", () => {
    const { rows } = rowsFor("ALPHA XXXXA BRAVO CHARL YYYYA");
    expect(shown(rows)).toEqual([
      "error: Route token XXXXA: not in the sector file.",
      "info: 1 point after CHARL is not in the sector file, on the way to LIRF: YYYYA.",
    ]);
  });

  it("a misspelt last fix of a flight that lands inside the file stays the engine's error", () => {
    const n = nav();
    n.airports.set("LFPG", { lat: 49.0097, lon: 2.5478 });
    const inside = rowsFor("ALPHA BRAVO CHARX", n, { to: "LFPG" });
    expect(shown(inside.rows)).toEqual(["error: Route token CHARX: not in the sector file."]);
    expect(inside.rows).toEqual(inside.raw);
    // The same typo on a flight that leaves the file cannot be told from its tail.
    const leaving = rowsFor("ALPHA BRAVO CHARX", n);
    expect(shown(leaving.rows)).toEqual([
      "info: 1 point after BRAVO is not in the sector file, on the way to LIRF: CHARX.",
    ]);
  });

  it("a route where nothing resolves is one error, not one per point", () => {
    expect(shown(rowsFor("XXXXA YYYYA ZZZZA").rows)).toEqual([
      "error: None of the route's 3 points are in the sector file (XXXXA YYYYA ZZZZA): it flies straight ahead.",
    ]);
    expect(shown(rowsFor("XXXXA").rows)).toEqual([
      "error: None of the route's 1 point is in the sector file (XXXXA): it flies straight ahead.",
    ]);
  });

  it("…also when a token the engine passes over silently sits among them", () => {
    // An airport that is not the last token adds no point and no finding.
    const n = nav();
    n.airports.set("LFPG", { lat: 49.0097, lon: 2.5478 });
    const { rows, routes } = rowsFor("XXXXA LFPG ZZZZA", n);
    expect(routes[0].pts).toEqual([]);
    expect(shown(rows)).toEqual([
      "error: None of the route's 2 points are in the sector file (XXXXA ZZZZA): it flies straight ahead.",
    ]);
  });

  it("each aircraft gets its own row, with its own index, callsign and last point", () => {
    const n = nav();
    const scn = parseScenario(
      [
        "CONTROLLER:LFEE_CTR:133.005",
        block("AAA1", "ALPHA YYYYA ZZZZA"), // tail only
        block("BBB2", "ALPHA XXXXA BRAVO WWWWA"), // a fault and a tail
        block("CCC3", "QQQQA RRRRA"), // nothing resolves
        block("DDD4", "ALPHA BRAVO CHARL"), // clean
      ].join("\n"),
    );
    const { rows } = run(scn, n);
    expect(rows.map((r: any) => [r.idx, r.cs, r.level, r.msg])).toEqual([
      [
        0,
        "AAA1",
        "info",
        "2 points after ALPHA are not in the sector file, on the way to LIRF: YYYYA ZZZZA.",
      ],
      [1, "BBB2", "error", "Route token XXXXA: not in the sector file."],
      [
        1,
        "BBB2",
        "info",
        "1 point after BRAVO is not in the sector file, on the way to LIRF: WWWWA.",
      ],
      [
        2,
        "CCC3",
        "error",
        "None of the route's 2 points are in the sector file (QQQQA RRRRA): it flies straight ahead.",
      ],
    ]);
  });

  it("an aircraft's grouped row stays with its other rows, in file order", () => {
    const scn = parseScenario(
      [
        "CONTROLLER:LFEE_CTR:133.005",
        block("AAA1", "ALPHA YYYYA"),
        block("BBB2", "ALPHA BRAVO", { extra: "REQALT:ZULU:5000" }),
      ].join("\n"),
    );
    const { rows } = run(scn, nav());
    expect(rows.map((r: any) => r.idx)).toEqual([0, 1]);
    expect(rows.map((r: any) => r.cs)).toEqual(["AAA1", "BBB2"]);
  });

  it("says nothing about the route of an aircraft that cannot be placed", () => {
    const { rows, raw } = rowsFor("ALPHA BRAVO YYYYA", nav(), { pos: "xx:yy" });
    expect(shown(raw)).toEqual(["error: Position line has no readable latitude and longitude."]);
    expect(rows).toEqual(raw);
  });

  it("changes nothing for a clean route, nor without navdata", () => {
    const clean = rowsFor("ALPHA BRAVO CHARL");
    expect(clean.rows).toEqual(clean.raw);
    const scn = scenario("ALPHA XXXXA");
    const routes = scn.aircraft.map((a: any) => resolveRoute(a, null, scn));
    expect(checks(scn, null, routes)).toEqual(lint(scn, null, routes));
  });

  it("every other lint rule still comes through (here: REQALT fix not on the route)", () => {
    const { rows } = rowsFor("ALPHA BRAVO YYYYA", nav(), { extra: "REQALT:ZULU:5000" });
    expect(shown(rows)).toEqual([
      "warn: REQALT fix ZULU is not on the simulated route.",
      "info: 1 point after BRAVO is not in the sector file, on the way to LIRF: YYYYA.",
    ]);
  });
});

describe("checks — rows about the deck's own output are left out", () => {
  // A ring of fixes 60 NM around a centre fix, and one beyond it for a bend.
  const wpts: any[] = [{ name: "CENTR", lat: 45, lon: 2 }];
  for (let k = 0; k < 24; k++) {
    const b = (k * 15 * Math.PI) / 180;
    wpts.push({
      name: `RIM${String(k).padStart(2, "0")}`,
      lat: 45 + Math.cos(b),
      lon: 2 + Math.sin(b) / Math.cos((45 * Math.PI) / 180),
    });
  }
  const deckNav = () => {
    const n = emptyNav();
    for (const w of wpts) addFix(n, w.name, w.lat, w.lon, "fix");
    return n;
  };
  // What the deck exports for aircraft placed by a spawn fix and a pre-entry offset.
  const exported = (acs: any[]) => {
    const text = generateSweatbox(
      {
        airportAlt: 0,
        ils: [],
        holdings: [],
        controllers: [{ callsign: "LFBB_CTR", freq: "125.100" }],
        aircraft: acs.map((o, i) => ({
          ...emptyAc(),
          callsign: `DCK${i}`,
          type: "A320",
          origin: "EGLL",
          dest: "LEMD",
          spawnMode: "waypoint",
          ...o,
        })),
      },
      wpts,
      { initPseudoPilot: "LFBB_CTR" },
    );
    return run(parseScenario(text), deckNav());
  };
  const about = (rows: any[], re: RegExp) => rows.filter((r: any) => re.test(r.msg));

  it("an aircraft at the deck's 1 NM minimum is not an error", () => {
    // Inbound from every rim fix to the centre, 1 NM before the rim fix: the
    // default offset of a manual aircraft and the floor of a rule.
    const { rows, raw } = exported(
      wpts.slice(1).map((w) => ({
        lat: w.lat,
        lon: w.lon,
        spawnWaypoint: w.name,
        preEntryNm: 1,
        simRoute: `${w.name} CENTR`,
        fpRoute: `${w.name} CENTR`,
      })),
    );
    // The engine flags those that read back a hair under 1 NM, printing "1.0 NM".
    expect(about(raw, /^Spawns /).length).toBeGreaterThan(0);
    expect(about(raw, /^Spawns /).every((r: any) => /^Spawns 1\.0 NM from /.test(r.msg))).toBe(
      true,
    );
    expect(about(rows, /^Spawns /)).toEqual([]);
    expect(rows.filter((r: any) => r.level === "error")).toEqual([]);
  });

  it("an aircraft really closer than that still is", () => {
    const { rows } = rowsFor("ALPHA BRAVO", nav(), { pos: "45.0000000:-0.0100000", to: "LIRF" });
    expect(shown(about(rows, /^Spawns /))).toEqual([
      "error: Spawns 0.4 NM from ALPHA. Keep at least 1 NM or EuroScope may turn it north.",
    ]);
  });

  it("a spawn the deck aims at the fix after its spawn fix is not a heading warning", () => {
    // 10 NM before RIM00 on the way in from RIM06 (a 90° bend at RIM00 towards CENTR).
    const { rows, raw } = exported([
      {
        lat: wpts[1].lat,
        lon: wpts[1].lon,
        spawnWaypoint: "RIM00",
        preEntryNm: 10,
        simRoute: "RIM00 CENTR",
        fpRoute: "RIM06 RIM00 CENTR",
      },
    ]);
    expect(about(raw, /^Spawn heading /)).toHaveLength(1);
    expect(about(rows, /^Spawn heading /)).toEqual([]);
  });

  it("a heading that points nowhere on the route still is", () => {
    // Heading 180° (field 9 = 2072) with the whole route due east.
    const { rows } = rowsFor("ALPHA BRAVO", nav(), { hdg: 2072 });
    expect(shown(about(rows, /^Spawn heading /))).toEqual([
      "warn: Spawn heading 180° but ALPHA bears 90° (90° off).",
    ]);
  });

  // ---- what the two rows stood in for must not be lost with them ----

  it("a first route point left behind keeps its warning (sim route not trimmed to the spawn fix)", () => {
    // RIM18 → CENTR → RIM06 is a straight line. The spawn was moved to CENTR
    // and the sim route still opens on RIM18: the deck aims at RIM06, dead
    // ahead and in line with CENTR, while the replay turns back to RIM18.
    const { rows, raw } = exported([
      {
        lat: wpts[0].lat,
        lon: wpts[0].lon,
        spawnWaypoint: "CENTR",
        preEntryNm: 10,
        simRoute: "RIM18 CENTR RIM06",
        fpRoute: "RIM18 CENTR RIM06",
      },
    ]);
    expect(about(raw, /^Spawn heading /)).toHaveLength(1);
    expect(about(rows, /^Spawn heading /)).toEqual(about(raw, /^Spawn heading /));
    expect(about(rows, /^Spawn heading /)[0].msg).toMatch(/but RIM18 bears .* \(1[78]\d° off\)/);
  });

  it("a spawn left pointing north at the 1 NM minimum gets the heading warning the engine skips", () => {
    // A hand-made aircraft (no spawnMode) whose second sim token is an airway:
    // the deck writes heading 0 whatever the track.
    const { scn, routes, rows, raw } = exported(
      wpts.slice(1).map((w) => ({
        spawnMode: undefined,
        lat: w.lat,
        lon: w.lon,
        spawnWaypoint: w.name,
        preEntryNm: 1,
        simRoute: `${w.name} UN858 CENTR`,
        fpRoute: `${w.name} UN858 CENTR`,
      })),
    );
    expect(scn.aircraft.every((a: any) => a.hdg === 0)).toBe(true);
    // The engine: a "Spawns 1.0 NM" error and no heading row for those under 1 NM.
    const under = scn.aircraft.filter(
      (a: any, i: number) => distNM(a.lat, a.lon, routes[i].pts[0].lat, routes[i].pts[0].lon) < 1,
    );
    expect(under.length).toBeGreaterThan(0);
    expect(about(raw, /^Spawns 1\.0 NM /)).toHaveLength(under.length);
    expect(about(rows, /^Spawns /)).toEqual([]);
    // Every aircraft that points well away from its first fix is warned, once.
    scn.aircraft.forEach((a: any, i: number) => {
      const p0 = routes[i].pts[0],
        off = Math.abs(angDiff(a.hdg, bearing(a.lat, a.lon, p0.lat, p0.lon)));
      const mine = about(rows, /^Spawn heading /).filter((r: any) => r.idx === i);
      if (off > 31) expect(mine.map((r: any) => [r.level, r.cs])).toEqual([["warn", a.callsign]]);
      if (off < 29) expect(mine).toEqual([]);
    });
  });

  it("a second route point really closer than 1 NM is not hidden behind the first at 1.0", () => {
    // Inbound course 0 to FFFFF on the equator, then back on itself: NNNNN is
    // 1.5 NM from FFFFF after a 150° turn, 0.8 NM from the spawn.
    const F = { name: "FFFFF", lat: 0, lon: 2 };
    const fixes = [
      { name: "PPPPP", ...destinationPoint(0, 2, 180, 40) },
      F,
      { name: "NNNNN", ...destinationPoint(0, 2, 150, 1.5) },
      { name: "EEEEE", ...destinationPoint(0, 2, 150, 31.5) },
    ];
    const text = generateSweatbox(
      {
        airportAlt: 0,
        ils: [],
        holdings: [],
        controllers: [{ callsign: "LFBB_CTR", freq: "125.100" }],
        aircraft: [
          {
            ...emptyAc(),
            callsign: "DCK0",
            type: "A320",
            origin: "EGLL",
            dest: "LEMD",
            spawnMode: "waypoint",
            lat: F.lat,
            lon: F.lon,
            spawnWaypoint: "FFFFF",
            preEntryNm: 1,
            simRoute: "FFFFF NNNNN EEEEE",
            fpRoute: "PPPPP FFFFF NNNNN EEEEE",
          },
        ],
      },
      fixes,
      { initPseudoPilot: "LFBB_CTR" },
    );
    const n = emptyNav();
    for (const w of fixes) addFix(n, w.name, w.lat, w.lon, "fix");
    const { rows, raw } = run(parseScenario(text), n);
    // The engine stops at FFFFF, which reads back a hair under 1 NM.
    expect(shown(about(raw, /^Spawns /))).toEqual([
      "error: Spawns 1.0 NM from FFFFF. Keep at least 1 NM or EuroScope may turn it north.",
    ]);
    expect(shown(about(rows, /^Spawns /))).toEqual([
      "error: Spawns 0.8 NM from NNNNN. Keep at least 1 NM or EuroScope may turn it north.",
    ]);
  });

  // ---- the edges of the two filters ----
  const S = "45.6000000:-0.1000000"; // north-west of ALPHA, off the line of fixes
  const to = (lat: number, lon: number) => Math.round(bearing(45.6, -0.1, lat, lon));
  const B = to(45, 0.7),
    C = to(45, 1.4);
  const enc = (h: number) => String(Math.round(h * 2.88) * 4);
  const several = (...b: string[]) =>
    run(parseScenario(["CONTROLLER:LFEE_CTR:133.005", ...b].join("\n")), nav());
  const hd = (rows: any[]) => about(rows, /^Spawn heading /).map((r: any) => r.cs);

  it("with two aircraft, only the one aimed at its own second point is left out (either order)", () => {
    const hand = (cs: string) => block(cs, "ALPHA BRAVO", { pos: S, hdg: enc(270) });
    const deck = (cs: string) => block(cs, "ALPHA CHARL", { pos: S, hdg: enc(C) });
    let r = several(hand("HND"), deck("DCK"));
    expect(hd(r.raw)).toEqual(["HND", "DCK"]);
    expect(hd(r.rows)).toEqual(["HND"]);
    r = several(deck("DCK"), hand("HND"));
    expect(hd(r.raw)).toEqual(["DCK", "HND"]);
    expect(hd(r.rows)).toEqual(["HND"]);
  });
  it("0.9 NM is still an error", () => {
    const { rows } = rowsFor("ALPHA BRAVO", nav(), { pos: "45.0000000:-0.0212000" });
    expect(shown(about(rows, /^Spawns /))).toEqual([
      "error: Spawns 0.9 NM from ALPHA. Keep at least 1 NM or EuroScope may turn it north.",
    ]);
  });
  it("10° left or right of the second point is still warned", () => {
    for (const h of [C - 10, C + 10]) {
      const r = rowsFor("ALPHA CHARL BRAVO", nav(), { pos: S, hdg: enc(h) });
      expect(hd(r.raw)).toEqual(["AFR1"]);
      expect(hd(r.rows)).toEqual(["AFR1"]);
    }
  });
  it("a heading aimed at the third point is still warned; at the second it is not", () => {
    let r = rowsFor("ALPHA CHARL BRAVO", nav(), { pos: S, hdg: enc(B) });
    expect(hd(r.raw)).toEqual(["AFR1"]);
    expect(hd(r.rows)).toEqual(["AFR1"]);
    r = rowsFor("ALPHA CHARL BRAVO", nav(), { pos: S, hdg: enc(C) });
    expect(hd(r.raw)).toEqual(["AFR1"]);
    expect(hd(r.rows)).toEqual([]);
  });
  it("a deck-aimed spawn with a point missing mid-route is still left out", () => {
    const r = rowsFor("ALPHA CHARL XXXXA BRAVO", nav(), { pos: S, hdg: enc(C) });
    expect(hd(r.raw)).toEqual(["AFR1"]);
    expect(hd(r.rows)).toEqual([]);
  });
  it("the 'near the field' row is not taken for the 1 NM row", () => {
    const text = [
      "AIRPORT_ALT:500",
      "ILS27:45.0000000:-0.7000000:270",
      "CONTROLLER:LFEE_CTR:133.005",
      block("AFR1", "ALPHA BRAVO").replace(":35000:0:", ":1000:0:"),
    ].join("\n");
    const r = run(parseScenario(text), nav());
    expect(about(r.raw, /^Spawns at /)).toHaveLength(1);
    expect(about(r.rows, /^Spawns at /)).toHaveLength(1);
  });
});

describe("autoUnit — ILS lines first, then the session's own ICAO, then the callsigns", () => {
  // The shape of the real manifest: a centre with its own maps, one with
  // FIR / UIR units and no "_maps", airports under their centre.
  const units = buildUnits({
    version: "1",
    LFFF: { _maps: ["0_Fond_Secteur"], LFPG: ["0_EGA_Paris"], LFPO: ["0_EGA_Orly"] },
    LFEE: { _maps: ["Carte_Trajectoires_UIR"], LFSB: ["0_Bale"] },
    LFBB: { "LFBB-FIR": ["0_FIR"], "LFBB-UIR": ["0_UIR"], LFBD: ["0_Bordeaux"], LFBO: ["0_CCA"] },
  });
  // A real Paris session lists only its neighbours as controllers.
  const paris: any = {
    ils: [],
    aircraft: [{ origin: "EGKK", dest: "LFPG", pseudo: "LFRR_CTR" }],
    controllers: [{ callsign: "LON_S_CTR" }, { callsign: "LFEE_CTR" }, { callsign: "LFMM_CTR" }],
  };
  const label = (u: any) => (u ? u.label : null);

  it("without an ICAO, the first French centre among the controllers wins — the neighbour", () => {
    expect(label(autoUnit(units, paris))).toBe("LFEE · ACC maps");
  });
  it("a centre's ICAO picks that centre's maps", () => {
    expect(label(autoUnit(units, paris, "LFFF"))).toBe("LFFF · ACC maps");
    expect(label(autoUnit(units, paris, " lfff "))).toBe("LFFF · ACC maps");
  });
  it("a centre with no maps of its own opens on its UIR unit", () => {
    expect(label(autoUnit(units, paris, "LFBB"))).toBe("LFBB · LFBB-UIR");
  });
  it("an airport's ICAO picks that airport's unit", () => {
    expect(label(autoUnit(units, paris, "LFPG"))).toBe("LFFF · LFPG");
    expect(label(autoUnit(units, paris, "LFBO"))).toBe("LFBB · LFBO");
  });
  it("an ICAO no unit matches falls back to the callsigns", () => {
    expect(label(autoUnit(units, paris, "TEST"))).toBe("LFEE · ACC maps");
    expect(label(autoUnit(units, paris, ""))).toBe("LFEE · ACC maps");
  });
  it("the ICAO alone decides when there is no scenario yet", () => {
    expect(label(autoUnit(units, null, "LFFF"))).toBe("LFFF · ACC maps");
    expect(autoUnit(units, null)).toBe(null);
    expect(autoUnit([], paris, "LFFF")).toBe(null);
  });

  // An approach session: ILS lines, traffic to Orly.
  const orly: any = {
    ils: [{ name: "25" }],
    aircraft: [
      { origin: "LFMN", dest: "LFPO", pseudo: "LFFF_CTR" },
      { origin: "LFBO", dest: "LFPO", pseudo: "LFFF_CTR" },
    ],
    controllers: [{ callsign: "LFPG_APP" }, { callsign: "LFPO_APP" }],
  };
  it("with ILS lines, the scenario's most common airport decides", () => {
    expect(label(autoUnit(units, orly))).toBe("LFFF · LFPO");
  });
  it("…and an ICAO that says otherwise does not override it", () => {
    expect(label(autoUnit(units, orly, "LFPG"))).toBe("LFFF · LFPO");
    expect(label(autoUnit(units, orly, "LFFF"))).toBe("LFFF · LFPO");
    expect(label(autoUnit(units, orly, "LFBB"))).toBe("LFFF · LFPO");
  });
  it("ILS lines with traffic to airports that have no unit fall through to the ICAO", () => {
    const odd: any = { ...orly, aircraft: [{ origin: "EGLL", dest: "LFOB", pseudo: "X" }] };
    expect(label(autoUnit(units, odd, "LFBB"))).toBe("LFBB · LFBB-UIR");
    expect(label(autoUnit(units, odd))).toBe(null);
  });
});

describe("the ICAO the deck hands to autoUnit — the slot name's, never the plate's", () => {
  const units = buildUnits({
    version: "1",
    LFFF: { _maps: ["0_Fond_Secteur"], LFPG: ["0_EGA_Paris"] },
    LFEE: { _maps: ["Carte_Trajectoires_UIR"] },
    LFBB: { "LFBB-FIR": ["0_FIR"], "LFBB-UIR": ["0_UIR"], LFBO: ["0_CCA"] },
  });
  const known = new Set(["LFPG", "LFPO", "LFBO"]);
  const ctl = (...cs: string[]) => cs.map((callsign) => ({ callsign, freq: "120.000" }));
  // An en-route session (no ILS lines) as the deck holds it, and the unit PREVIEW opens on.
  const open = (slot: any) => {
    const scn = {
      ils: [],
      aircraft: [{ origin: "EGKK", dest: "LIRF", pseudo: "" }],
      controllers: slot.controllers,
    };
    const u = autoUnit(units, scn, seedFromName(slot.name).icao || "");
    return u ? u.label : null;
  };
  const before = (slot: any) => {
    const scn = { ils: [], aircraft: [{ origin: "EGKK", dest: "LIRF", pseudo: "" }], ...slot };
    const u = autoUnit(units, scn);
    return u ? u.label : null;
  };

  it("a slot named after the file convention opens on its own centre, not a neighbour's", () => {
    const slot = { name: "LFFF_2.3_CONFIG26", controllers: ctl("LON_S_CTR", "LFEE_CTR") };
    expect(before(slot)).toBe("LFEE · ACC maps");
    expect(open(slot)).toBe("LFFF · ACC maps");
  });
  it("a loose name counts too, and an airport name picks the airport", () => {
    expect(open({ name: "LFFF Paris ACC", controllers: ctl("LFEE_CTR", "LFPG_APP") })).toBe(
      "LFFF · ACC maps",
    );
    expect(open({ name: "lfbo north", controllers: ctl("LFBB_CTR") })).toBe("LFBB · LFBO");
    expect(open({ name: "LFBB_1_1_NORTH32", controllers: ctl("LFMM_CTR") })).toBe(
      "LFBB · LFBB-UIR",
    );
  });
  it("a name that spells no ICAO, or no unit, changes nothing", () => {
    for (const name of ["Untitled", "Evening rush", "Test session", "Nice approach", "", null]) {
      const slot = { name, controllers: ctl("LFPG_APP", "LFEE_CTR", "LFFF_CTR") };
      expect(open(slot)).toBe(before(slot));
    }
  });
  it("the plate's ICAO is not used: pinned by an unrelated edit, it is only the plate's guess", () => {
    // What DeckApp.setExport stores when the mentor toggles the pseudo-pilot:
    // every derived token is pinned, the guessed ICAO (LFPG) included.
    const slot: any = { name: "Untitled", controllers: ctl("LFFF_E_CTR", "LFEE_CTR", "LFPG_APP") };
    const derived = deriveExportSettings(slot, {}, known);
    expect([derived.pinned, derived.settings.icao]).toEqual([false, "LFPG"]);
    slot.exportSettings = { ...derived.settings, autoAssign: !derived.settings.autoAssign };
    const pinned = deriveExportSettings(slot, {}, known);
    expect([pinned.pinned, pinned.settings.icao]).toEqual([true, "LFPG"]);
    // PREVIEW opens where it did before the plate was touched.
    expect(open(slot)).toBe("LFFF · ACC maps");
    expect(open(slot)).toBe(before(slot));
  });
});
