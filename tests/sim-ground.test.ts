// PREVIEW and ground traffic: an aircraft that starts on the field stands
// where it starts (grounded() in src/sim/checks.ts, used by the tray's
// computeSim). tests/fixtures is read, never written; the navdata is made up.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseScenario, loadSeries, distNM } from "../src/sim/engine";
import { navFromDeck } from "../src/sim/navFromDeck";
import { grounded, ON_FIELD_FT } from "../src/sim/checks";
import { computeSim, lossesOf } from "../src/deck/trays/PreviewTray";
import { generateSweatbox } from "../src/core/generateSweatbox";
import { emptyAc } from "../src/core/model";
import { AIRPORTS, buildGroundAircraft, defaultGroundConfig } from "../src/core/ground";

const read = (name: string) => readFileSync(join(__dirname, "fixtures", `${name}.scn`), "utf8");
const GROUND = read("s1-ground-lfbo"); // AIRPORT_ALT:499.0, ten aircraft at 499 ft

// An invented sector file around Toulouse. Two of the fixture's placeholder
// destinations resolve to a point, far away, the way the first fix of a pool
// route does; the others (LFPO, LIRF, LFBF) are not in the file at all.
const WPTS = [
  { name: "EGLL", lat: 51.47, lon: -0.46, type: "FIXES" },
  { name: "LFLL", lat: 45.73, lon: 5.08, type: "FIXES" },
  { name: "NORTH", lat: 44.2, lon: 1.37, type: "FIXES" },
  { name: "FARNO", lat: 45.2, lon: 1.37, type: "FIXES" },
];
const nav = () => navFromDeck(WPTS, [{ name: "LFBO", lat: 43.629, lon: 1.364 }], [], []);
const sim = (text: string) => computeSim(text, nav());
const msgs = (s: any) => s.issues.map((r: any) => `${r.level}: ${r.cs || "File"} ${r.msg}`);
const about = (s: any, re: RegExp) => s.issues.filter((r: any) => re.test(r.msg));
// Rows that describe an aircraft flying off from where it starts.
const FLOWN = /fl(y|ies) straight ahead|NM from the spawn position|^Spawn heading |^Route token /;
const moved = (tr: any) => distNM(tr.lat[0], tr.lon[0], tr.lat[tr.n - 1], tr.lon[tr.n - 1]);

describe("the ground fixture — aircraft parked at field elevation are not flown", () => {
  it("the same file 5000 ft higher shows what flying them reports", () => {
    // Nothing but the altitude differs: this is what PREVIEW listed before.
    const s = sim(GROUND.replace(/:499:0:/g, ":5499:0:"));
    expect(s.parked).toEqual(new Array(10).fill(false));
    expect(lossesOf(s, 5).length).toBeGreaterThan(0);
    expect(about(s, /fl(y|ies) straight ahead/).length).toBeGreaterThan(0);
    expect(about(s, /NM from the spawn position/).length).toBeGreaterThan(0);
  });

  it("every aircraft stands: no track, no separation loss, nothing in the load strip", () => {
    const s = sim(GROUND);
    expect(s.scn.airportAlt).toBe(499);
    expect(s.parked).toEqual(new Array(10).fill(true));
    expect(s.tracks.every((tr: any) => tr.n === 0)).toBe(true);
    expect(lossesOf(s, 3)).toEqual([]);
    expect(lossesOf(s, 5)).toEqual([]);
    const load = loadSeries(
      s.tracks.filter((tr: any) => tr.n),
      s.T,
      60,
    );
    expect(Math.max(...load)).toBe(0);
  });

  it("CHECKS says nothing about their routes, and keeps the rows about the file", () => {
    const s = sim(GROUND);
    expect(about(s, FLOWN)).toEqual([]);
    // The fixture was exported without a pseudo-pilot: that is all there is to say.
    expect(msgs(s)).toEqual(
      s.scn.aircraft.map((a: any) => `warn: ${a.callsign} No INITIALPSEUDOPILOT line.`),
    );
  });

  it("the replay still covers the session: each start time, and 5 minutes after the last", () => {
    const s = sim(GROUND);
    expect(s.tracks.map((tr: any) => tr.t0)).toEqual(
      s.scn.aircraft.map((a: any) => Math.round(a.start * 60)),
    );
    expect(s.T).toBe(25 * 60 + 300);
  });

  it("without navdata too", () => {
    const s = computeSim(GROUND, null);
    expect(s.parked).toEqual(new Array(10).fill(true));
    expect(lossesOf(s, 5)).toEqual([]);
    expect(msgs(s)).toEqual(
      s.scn.aircraft.map((a: any) => `warn: ${a.callsign} No INITIALPSEUDOPILOT line.`),
    );
  });
});

describe("SETUP's airport altitude and GROUND's elevation are two numbers", () => {
  // A slot whose AIRPORT ALTITUDE does not follow its ground traffic: one
  // generated before GENERATE set it (tests/ground-altitude.test.ts), or one
  // whose altitude was put back to 0 since. GROUND parks at the field's own
  // elevation either way.
  const UNSET = GROUND.replace("AIRPORT_ALT:499.0", "AIRPORT_ALT:0.0");

  it("the builder and the serializer keep them apart: GROUND's elevation, the scenario's AIRPORT_ALT", () => {
    const cfg = { ...defaultGroundConfig(), airport: "LFBO", depRwy: "14R", arrRwy: "14L" };
    const { aircraft } = buildGroundAircraft(cfg, [], [], {});
    expect(aircraft.length).toBeGreaterThan(0);
    expect(aircraft.every((a: any) => a.alt === AIRPORTS.LFBO.elevation)).toBe(true);
    const text = generateSweatbox(
      { airportAlt: 0, ils: [], holdings: [], controllers: [], aircraft },
      [],
    );
    expect(text).toContain("AIRPORT_ALT:0.0");
    expect(grounded(parseScenario(text))).toEqual(aircraft.map(() => true));
  });

  it("traffic parked 499 ft above an unset AIRPORT_ALT still stands, and CHECKS says so once", () => {
    const s = sim(UNSET);
    expect(s.parked).toEqual(new Array(10).fill(true));
    expect(lossesOf(s, 5)).toEqual([]);
    expect(about(s, FLOWN)).toEqual([]);
    expect(msgs(s).filter((m: string) => /^warn: File /.test(m))).toEqual([
      "warn: File 10 aircraft stand on LFBO, elevation 499 ft, but AIRPORT_ALT is 0. Set AIRPORT ALTITUDE in SETUP to 499: EuroScope takes the field's elevation from that line.",
    ]);
    // The file's row comes first, like the engine's own.
    expect(s.issues[0].idx).toBe(-1);
  });

  it("…also when the file has no AIRPORT_ALT line at all", () => {
    const s = sim(GROUND.replace("AIRPORT_ALT:499.0\n", ""));
    expect(s.scn.airportAlt).toBe(null);
    expect(s.parked).toEqual(new Array(10).fill(true));
    expect(msgs(s).filter((m: string) => /^warn: File /.test(m))).toEqual([
      "warn: File 10 aircraft stand on LFBO, elevation 499 ft, but AIRPORT_ALT is not set. Set AIRPORT ALTITUDE in SETUP to 499: EuroScope takes the field's elevation from that line.",
    ]);
  });

  it("no such row when the two agree, or differ by less than the margin", () => {
    expect(about(sim(GROUND), /AIRPORT_ALT/)).toEqual([]);
    expect(
      about(sim(GROUND.replace("AIRPORT_ALT:499.0", "AIRPORT_ALT:480.0")), /AIRPORT_ALT/),
    ).toEqual([]);
  });

  it("GROUND's elevation counts only on that field", () => {
    // An LFBO departure at 499 ft, 60 NM north of Toulouse: nothing says it stands.
    const away = UNSET.replace("43.6330000:1.3680000", "44.6330000:1.3680000");
    const s = sim(away);
    expect(s.parked).toEqual([false, ...new Array(9).fill(true)]);
    expect(s.tracks[0].n).toBeGreaterThan(0);
  });
});

describe("an airborne departure still flies", () => {
  const block = (cs: string, pos: string, alt: number, route: string, extra = "") =>
    [
      "PSEUDOPILOT:ALL",
      `@N:${cs}:1000:1:${pos}:${alt}:0:0:0`,
      `$FP${cs}:*A:I:A320:420:LFBO:0000:0000:35000:EGLL:00:00:0:0::/v/:${route}`,
      `$ROUTE:${route}`,
      "DELAY:3:7",
      "INITIALPSEUDOPILOT:LFBO_TWR",
      extra,
    ].join("\n");
  const POS = "43.7000000:1.3700000"; // 4 NM north of the stands

  it("the deck's own hand-made departure: 1200 ft, 808 ft above the field", () => {
    // emptyAc(true) as the deck exports it, on a scenario whose AIRPORT_ALT is
    // LFPG's elevation and with an ILS line next to it: the tray's "dep" class
    // and the engine's 1000 ft band both hold it, and it must not be frozen.
    const text = generateSweatbox(
      {
        airportAlt: 392,
        ils: [{ name: "27L", lat1: 49.0247, lon1: 2.5617, lat2: 49.0206, lon2: 2.5133 }],
        holdings: [],
        controllers: [{ callsign: "LFPG_APP", freq: "126.430" }],
        aircraft: [
          {
            ...emptyAc(true),
            callsign: "AFR1",
            type: "A320",
            origin: "LFPG",
            dest: "LFBO",
            fpRoute: "WEST1 WEST2",
            simRoute: "WEST1 WEST2",
          },
        ],
      },
      [],
      { initPseudoPilot: "LFPG_APP" },
    );
    const wpts = [
      { name: "WEST1", lat: 49.0, lon: 2.2, type: "FIXES" },
      { name: "WEST2", lat: 48.9, lon: 1.6, type: "FIXES" },
    ];
    const s = computeSim(
      text,
      navFromDeck(wpts, [{ name: "LFPG", lat: 49.0097, lon: 2.5478 }], [], []),
    );
    const a = s.scn.aircraft[0];
    expect([a.alt, s.scn.airportAlt]).toEqual([1200, 392]);
    expect(s.kinds).toEqual(["dep"]);
    expect(about(s, /may treat it as on the ground/)).toHaveLength(1);
    expect(s.parked).toEqual([false]);
    expect(s.tracks[0].n).toBeGreaterThan(0);
    expect(moved(s.tracks[0])).toBeGreaterThan(30);
  });

  it("a rule's departures (the departures fixture) all fly", () => {
    const s = sim(read("s3-departures-natural"));
    expect(s.parked).toEqual([false, false, false]);
    expect(s.tracks.every((tr: any) => tr.n > 0)).toBe(true);
  });

  it("among parked traffic: it flies, they stand, and overflying them is no loss", () => {
    // 1300 ft: 801 ft above the field and above the stands it passes on its
    // way out — were they traffic, that would be a loss with each of them.
    const s = sim(`${GROUND}\n${block("DEP1", POS, 1300, "NORTH FARNO")}`);
    expect(s.parked).toEqual([...new Array(10).fill(true), false]);
    expect(s.tracks[10].n).toBeGreaterThan(0);
    expect(moved(s.tracks[10])).toBeGreaterThan(30);
    expect(lossesOf(s, 5)).toEqual([]);
    expect(Math.max(...loadSeries([s.tracks[10]], s.T, 60))).toBe(1);
  });

  it("…and its route is still checked", () => {
    const s = sim(`${GROUND}\n${block("DEP1", POS, 1300, "NORTH XXXXA FARNO")}`);
    expect(msgs(s).filter((m: string) => / DEP1 /.test(m))).toEqual([
      "error: DEP1 Route token XXXXA: not in the sector file.",
    ]);
  });

  it("the line is the field's elevation plus 100 ft, not the engine's 1000 ft", () => {
    expect(ON_FIELD_FT).toBe(100);
    const at = (alt: number) => sim(`AIRPORT_ALT:499.0\n${block("DEP1", POS, alt, "NORTH FARNO")}`);
    for (const alt of [0, 499, 599]) expect(at(alt).parked).toEqual([true]);
    for (const alt of [600, 1307, 1498, 5000]) {
      const s = at(alt);
      expect(s.parked).toEqual([false]);
      expect(s.tracks[0].n).toBeGreaterThan(0);
    }
  });

  it("no AIRPORT_ALT line, no readable altitude or position: not taken for parked", () => {
    // 60 NM from the field: neither an AIRPORT_ALT nor a GROUND field to stand on.
    expect(sim(block("DEP1", "44.7000000:1.3700000", 0, "NORTH FARNO")).parked).toEqual([false]);
    expect(sim(`AIRPORT_ALT:499.0\n${block("DEP1", POS, NaN, "NORTH FARNO")}`).parked).toEqual([
      false,
    ]);
    expect(sim(`AIRPORT_ALT:499.0\n${block("DEP1", "xx:yy", 499, "NORTH FARNO")}`).parked).toEqual([
      false,
    ]);
  });
});

describe("CHECKS for an aircraft on the field — which rows go, which stay", () => {
  // One aircraft at the same place on the field: once at 499 ft, once at 5499 ft.
  const one = (alt: number, o: any = {}) =>
    sim(
      [
        "AIRPORT_ALT:499.0",
        o.ils ? "ILS14R:43.6440000:1.3460000:143" : "",
        "CONTROLLER:LFBO_TWR:118.100",
        "PSEUDOPILOT:ALL",
        `@N:GND1:${o.squawk || "2000"}:1:43.6330000:1.3680000:${alt}:0:1612:0`,
        o.noFp
          ? ""
          : `$FPGND1:*A:I:A320:420:LFBO:0000:0000:35000:EGLL:00:00:0:0::/v/:${o.route ?? "FARNO XXXXA EGLL YYYYA"}`,
        `$ROUTE:${o.route ?? "FARNO XXXXA EGLL YYYYA"}`,
        "DELAY:3:7",
        o.reqalt ? "REQALT:ZULU:5000" : "",
        o.pp === false ? "" : "INITIALPSEUDOPILOT:LFBO_TWR",
        o.twice ? "PSEUDOPILOT:ALL\n@N:GND1:2000:1:43.6334000:1.3683000:499:0:1612:0" : "",
      ].join("\n"),
    );
  const rows = (s: any) => s.issues.map((r: any) => `${r.level}: ${r.msg}`);

  it("flown, the route collects its rows; parked, none", () => {
    expect(rows(one(5499, { reqalt: true }))).toEqual([
      "error: Route token XXXXA: not in the sector file.",
      "warn: Spawn heading 140° but FARNO bears 0° (140° off).",
      "warn: REQALT fix ZULU is not on the simulated route.",
      "info: 1 point after EGLL is not in the sector file, on the way to EGLL: YYYYA.",
    ]);
    expect(rows(one(5499, { route: "EGLL" }))).toEqual([
      "warn: Spawn heading 140° but EGLL bears 352° (148° off).",
      "warn: First route point EGLL is 476 NM from the spawn position.",
    ]);
    expect(rows(one(499, { reqalt: true }))).toEqual([]);
    expect(rows(one(499, { route: "EGLL" }))).toEqual([]);
  });

  it("a route the sector file knows nothing of, or no route at all, is not 'flies straight ahead'", () => {
    expect(rows(one(5499, { route: "DCT LFBD" }))).toEqual([
      "error: None of the route's 1 point is in the sector file (LFBD): it flies straight ahead.",
    ]);
    expect(rows(one(5499, { route: "" }))).toEqual([
      "error: No simulated route: the aircraft will fly straight ahead.",
    ]);
    expect(rows(one(499, { route: "DCT LFBD" }))).toEqual([]);
    expect(rows(one(499, { route: "" }))).toEqual([]);
  });

  it("callsign, flight plan, squawk and pseudo-pilot rows stay", () => {
    expect(rows(one(499, { twice: true, squawk: "0000", pp: false }))).toEqual([
      "warn: Squawk 0000 makes EuroScope show the target as a vehicle.",
      "warn: No INITIALPSEUDOPILOT line.",
      "error: Callsign appears twice (lines 5 and 12).",
      "error: No $FP line follows the position line.",
      "warn: No INITIALPSEUDOPILOT line.",
    ]);
    expect(rows(one(499, { noFp: true }))).toEqual([
      "error: No $FP line follows the position line.",
    ]);
  });

  it("with ILS lines, 'may treat it as on the ground' is a note for an aircraft that stands", () => {
    expect(rows(one(499, { ils: true }))).toEqual([
      "info: Spawns at 499 ft near the field (elevation 499 ft). EuroScope may treat it as on the ground.",
    ]);
  });

  it("…and stays a warning for one that flies here inside the engine's 1000 ft band", () => {
    const s = one(1300, { ils: true, route: "NORTH FARNO" });
    expect(s.parked).toEqual([false]);
    expect(rows(s).filter((r: string) => /on the ground/.test(r))).toEqual([
      "warn: Spawns at 1300 ft near the field (elevation 499 ft). EuroScope may treat it as on the ground.",
    ]);
  });
});
