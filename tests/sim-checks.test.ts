// PORT-ONLY tests for what the PREVIEW tray adds around the ported engine:
// the grouped CHECKS rows (src/sim/checks.ts) and the map unit taken from the
// scenario's own ICAO. Nothing here touches the generators.
import { describe, it, expect } from "vitest";
import { emptyNav, addFix, parseScenario, resolveRoute, lint } from "../src/sim/engine";
import { checks, splitUnresolved } from "../src/sim/checks";
import { autoUnit, buildUnits } from "../src/sim/cofrance";

// ALPHA, BRAVO and CHARL are in the "sector file"; everything else is not.
const nav = () => {
  const n = emptyNav();
  addFix(n, "ALPHA", 45, 0, "fix");
  addFix(n, "BRAVO", 45, 0.7, "fix");
  addFix(n, "CHARL", 45, 1.4, "fix");
  return n;
};
const scenario = (route: string, extra = "") =>
  parseScenario(
    [
      "CONTROLLER:LFEE_CTR:133.005",
      "PSEUDOPILOT:ALL",
      "@N:AFR1:1000:1:45.0000000:-0.7000000:35000:0:1036:0",
      `$FPAFR1:*A:I:A320:450:EGLL:0000:0000:35000:LIRF:00:00:0:0::/v/:${route}`,
      `$ROUTE:${route}`,
      "DELAY:3:7",
      "INITIALPSEUDOPILOT:LFEE_CTR",
      extra,
    ].join("\n"),
  );
const rowsFor = (route: string, n: any = nav()) => {
  const scn = scenario(route);
  const routes = scn.aircraft.map((a: any) => resolveRoute(a, n, scn));
  return { scn, routes, rows: checks(scn, n, routes), raw: lint(scn, n, routes) };
};
const shown = (rows: any[]) => rows.map((r) => `${r.level}: ${r.msg}`);

describe("splitUnresolved — faults before a known point, the tail after the last one", () => {
  it("splits on the last point the sector file knows", () => {
    const { scn, routes } = rowsFor("ALPHA XXXXA BRAVO CHARL YYYYA ZZZZA");
    const s = splitUnresolved(scn.aircraft[0], routes[0]);
    expect(s.head.map((u: any) => u.name)).toEqual(["XXXXA"]);
    expect(s.tail.map((u: any) => u.name)).toEqual(["YYYYA", "ZZZZA"]);
  });

  it("airways and speed/level groups between tail points do not end the tail", () => {
    const { scn, routes } = rowsFor("ALPHA BRAVO YYYYA UN858 ZZZZA N0450F350 WWWWA L12");
    const s = splitUnresolved(scn.aircraft[0], routes[0]);
    expect(s.head).toEqual([]);
    expect(s.tail.map((u: any) => u.name)).toEqual(["YYYYA", "ZZZZA", "WWWWA"]);
  });

  it("a name that fails mid-route and again at the end is split by position", () => {
    const { scn, routes } = rowsFor("ALPHA YYYYA BRAVO YYYYA");
    const s = splitUnresolved(scn.aircraft[0], routes[0]);
    expect([s.head.length, s.tail.length]).toEqual([1, 1]);
  });

  it("a fully resolved route has neither", () => {
    const { scn, routes } = rowsFor("ALPHA BRAVO CHARL");
    expect(splitUnresolved(scn.aircraft[0], routes[0])).toEqual({ head: [], tail: [] });
  });
});

describe("checks — the tray's CHECKS rows", () => {
  it("groups a route's tail beyond the sector file into ONE note naming the last known point", () => {
    const { rows, raw } = rowsFor(
      "ALPHA BRAVO CHARL SRN KALIK EMBOS MAREL ROSKI MEDAL MARON EKOLA L12 GZO",
    );
    expect(raw.filter((r: any) => r.level === "error")).toHaveLength(9); // the engine: one each
    expect(shown(rows).filter((r) => !/^info: Airway/.test(r))).toEqual([
      "info: Route goes on outside the sector file after CHARL: SRN KALIK EMBOS MAREL ROSKI MEDAL +3.",
    ]);
  });

  it("keeps a point that fails between two known ones as an error", () => {
    const { rows } = rowsFor("ALPHA XXXXA BRAVO CHARL YYYYA");
    expect(shown(rows)).toEqual([
      "error: Route token XXXXA: not in the sector file.",
      "info: Route goes on outside the sector file after CHARL: YYYYA.",
    ]);
  });

  it("a route where nothing resolves is one error, not one per point", () => {
    const { rows } = rowsFor("XXXXA YYYYA ZZZZA");
    expect(shown(rows)).toEqual([
      "error: None of the route's 3 points are in the sector file (XXXXA YYYYA ZZZZA): it flies straight ahead.",
    ]);
  });

  it("…also when a token the engine passes over silently sits among them", () => {
    // An airport that is not the last token adds no point and no finding.
    const n = nav();
    n.airports.set("LFPG", { lat: 49.0097, lon: 2.5478 });
    const { rows, routes, scn } = rowsFor("XXXXA LFPG ZZZZA", n);
    expect(routes[0].pts).toEqual([]);
    expect(shown(rows)).toEqual([
      "error: None of the route's 2 points are in the sector file (XXXXA ZZZZA): it flies straight ahead.",
    ]);
    expect(splitUnresolved(scn.aircraft[0], routes[0]).head).toEqual([]);
  });

  it("changes nothing for a clean route, nor without navdata", () => {
    const clean = rowsFor("ALPHA BRAVO CHARL");
    expect(clean.rows).toEqual(clean.raw);
    const scn = scenario("ALPHA XXXXA");
    const routes = scn.aircraft.map((a: any) => resolveRoute(a, null, scn));
    expect(checks(scn, null, routes)).toEqual(lint(scn, null, routes));
  });

  it("every other lint rule still comes through (here: REQALT fix not on the route)", () => {
    const scn = scenario("ALPHA BRAVO YYYYA", "REQALT:ZULU:5000");
    const n = nav();
    const routes = scn.aircraft.map((a: any) => resolveRoute(a, n, scn));
    expect(shown(checks(scn, n, routes))).toEqual([
      "warn: REQALT fix ZULU is not on the simulated route.",
      "info: Route goes on outside the sector file after BRAVO: YYYYA.",
    ]);
  });
});

describe("autoUnit — the scenario's own ICAO comes first", () => {
  const units = buildUnits({
    version: "1",
    LFFF: { _maps: ["0_Fond_Secteur"], LFPG: ["0_EGA_Paris"] },
    LFEE: { _maps: ["Carte_Trajectoires_UIR"], LFSB: ["0_Bale"] },
    LFBB: { LFBO: ["0_CCA_Toulouse"] },
  });
  // A real Paris session lists only its neighbours as controllers.
  const paris: any = {
    ils: [],
    aircraft: [{ origin: "EGKK", dest: "LFPG", pseudo: "LFRR_CTR" }],
    controllers: [{ callsign: "LON_S_CTR" }, { callsign: "LFEE_CTR" }, { callsign: "LFMM_CTR" }],
  };
  const label = (u: any) => (u ? u.label : null);

  it("without it, the first French centre among the controllers wins — the neighbour", () => {
    expect(label(autoUnit(units, paris))).toBe("LFEE · ACC maps");
  });
  it("a centre's ICAO picks that centre's maps", () => {
    expect(label(autoUnit(units, paris, "LFFF"))).toBe("LFFF · ACC maps");
    expect(label(autoUnit(units, paris, "lfff"))).toBe("LFFF · ACC maps");
  });
  it("an airport's ICAO picks that airport's unit", () => {
    expect(label(autoUnit(units, paris, "LFPG"))).toBe("LFFF · LFPG");
    expect(label(autoUnit(units, paris, "LFBO"))).toBe("LFBB · LFBO");
  });
  it("an ICAO no unit matches falls back to the scenario", () => {
    expect(label(autoUnit(units, paris, "TEST"))).toBe("LFEE · ACC maps");
    expect(label(autoUnit(units, paris, ""))).toBe("LFEE · ACC maps");
  });
  it("with ILS lines and no ICAO, the most common airport still decides", () => {
    const app: any = { ...paris, ils: [{ name: "26L" }] };
    expect(label(autoUnit(units, app))).toBe("LFFF · LFPG");
  });
});
