// routeCheck — the pool's IFPS-style route check (7.13.0). Pure: no generator
// is involved, so these tests build navdata by hand. The home FIR is a square
// 43–46N / 2W–2E ("LFBB"); "LECM" south of it is a neighbour the ESE outlines
// but whose fixes the sector file does not carry.
import { describe, it, expect } from "vitest";
import {
  buildRouteCheckCtx,
  checkPoolEntry,
  fplText,
  routeCheckTitle,
  routeError,
} from "../src/core/routeCheck";

const square = (s: number, w: number, n: number, e: number, ord = 0) => [
  [s, w, n, w, 0, 999999, ord],
  [n, w, n, e, 0, 999999, ord],
  [n, e, s, e, 0, 999999, ord],
  [s, e, s, w, 0, 999999, ord],
];
const FIR = { LFBB: square(43, -2, 46, 2), LECM: square(40, -2, 43, 2) };
const WPTS = [
  { name: "OKIPA", lat: 44, lon: 0 },
  { name: "BALAN", lat: 45, lon: 0 },
  { name: "GAI", lat: 44.5, lon: -1, type: "VOR" },
  { name: "TOU", lat: 43.6, lon: 1.4, type: "VOR" },
  { name: "NEBUL", lat: 44.1, lon: 0.05 },
  { name: "SOFIA", lat: 45.5, lon: 1 },
];
const APTS = [
  { name: "LFBO", lat: 43.63, lon: 1.37 },
  { name: "LFBD", lat: 44.83, lon: -0.7 },
  { name: "LFPG", lat: 49, lon: 2.5 },
];
const STARS = [{ airport: "LFBO", runway: "14R", name: "AGN8A", waypoints: ["AGN"], iaf: "AGN" }];
const ctx = () =>
  buildRouteCheckCtx({ waypoints: WPTS, airports: APTS, firBounds: FIR, stars: STARS });
const E = (o: any = {}) => ({
  callsign: "AFR123",
  type: "A320",
  origin: "LFBD",
  dest: "LFBO",
  cruiseFL: 350,
  route: "OKIPA DCT TOU",
  ...o,
});
const run = (o: any = {}, c = ctx()) => checkPoolEntry(E(o), c);
const codes = (o: any = {}, c = ctx()) => run(o, c).findings.map((f) => `${f.sev}:${f.code}`);

describe("routeCheck — context", () => {
  it("takes the home FIRs from the sector file's airports and tells new outlines from old", () => {
    const c = ctx();
    expect(c.homePrefix).toBe("LF");
    expect(c.coverage).toBe("geometry");
    expect(c.staleEse).toBe(false);
    expect(c.inside({ lat: 44, lon: 0 })).toBe(true);
    expect(c.inside({ lat: 42, lon: 0 })).toBe(false); // inside LECM, not home
    const old = buildRouteCheckCtx({
      waypoints: WPTS,
      airports: APTS,
      firBounds: { LFBB: square(43, -2, 46, 2).map((s) => s.slice(0, 6)) },
    });
    expect(old.coverage).toBe("span");
    expect(old.staleEse).toBe(true);
  });
});

describe("routeCheck — a clean plan", () => {
  it("passes, counts the points it judged, and is cached per entry", () => {
    const c = ctx();
    const e = E({ route: "N0450F350 OKIPA DCT BALAN DCT TOU" });
    const r = checkPoolEntry(e, c);
    expect(r).toMatchObject({ status: "ok", findings: [], checked: 3, outside: 0 });
    expect(checkPoolEntry(e, c)).toBe(r);
    expect(routeCheckTitle(r, c)).toContain("✓ 3 points checked");
    expect(routeCheckTitle(r, c)).toContain("not a Eurocontrol validation");
  });

  it("accepts what IFPS accepts: leading/trailing DCT, an opening airway, lat/long, NAT, a SID after the group", () => {
    expect(codes({ route: "DCT OKIPA DCT TOU DCT" })).toEqual([]);
    expect(codes({ route: "UN872 OKIPA UT10 TOU" })).toEqual([]);
    expect(codes({ route: "OKIPA 4430N00030E TOU" })).toEqual([]);
    expect(codes({ route: "OKIPA NATA TOU" })).toEqual([]);
    expect(codes({ route: "N0450F350 OKIP6W OKIPA UN872 TOU AGN8A" })).toEqual([]);
    expect(codes({ route: "OKIPA/N0440F330 TOU" })).toEqual([]);
    expect(codes({ route: "OKIPA TOU" })).toEqual([]); // stripped DCT: legal for EuroScope
  });
});

describe("routeCheck — incorrect routes", () => {
  it("flags a point the navdata does not know where the route is inside the home FIRs", () => {
    const r = run({ route: "OKIPA DCT BALOM DCT TOU" });
    expect(r.status).toBe("err");
    expect(r.findings).toEqual([
      { sev: "err", code: "PT", msg: "BALOM is not in your navdata — a typo or an old name?" },
    ]);
  });

  it("uses the aerodromes as anchors, so a bad first fix out of a home airport is judged", () => {
    expect(codes({ route: "OKIPU DCT TOU" })).toEqual(["err:PT"]);
    expect(codes({ route: "OKIPPA DCT TOU" })).toEqual(["err:SYN"]); // 6 letters: not a name at all
  });

  it("never flags a fix over a neighbour's airspace — it is counted as outside", () => {
    // LFBO → somewhere in Spain: PPN sits between TOU and the (unknown) end.
    const r = run({ dest: "LEBL", route: "TOU DCT PPN DCT LOBAR" });
    expect(r.findings.filter((f) => f.code === "PT")).toEqual([]);
    expect(r.outside).toBe(2);
    expect(routeCheckTitle(r, ctx())).toContain("2 points outside your navdata");
  });

  it("with an outline-less ESE it still judges points between two known ones, as a warning", () => {
    const c = buildRouteCheckCtx({
      waypoints: WPTS,
      airports: APTS,
      firBounds: { LFBB: square(43, -2, 46, 2).map((s) => s.slice(0, 6)) },
    });
    const r = run({ route: "OKIPA DCT BALOM DCT TOU" }, c);
    expect(r.status).toBe("warn");
    expect(r.findings[0].msg).toContain("re-load your .ese");
    expect(routeCheckTitle(r, c)).toContain("parsed by an older version");
  });

  it("catches the syntax IFPS refuses", () => {
    expect(codes({ route: "OKIPA DCT DCT TOU" })).toEqual(["err:SYN"]);
    expect(codes({ route: "OKIPA UN872 DCT TOU" })).toEqual(["err:SYN"]);
    expect(codes({ route: "OKIPA DCT UN872 TOU" })).toEqual(["err:SYN"]);
    expect(codes({ route: "LFBD/23 OKIPA TOU" })).toEqual(["err:RWY"]);
    expect(codes({ route: "OKIPA RW14R TOU" })).toEqual(["err:RWY"]);
    expect(codes({ route: "OKIPA/N450 TOU" })).toEqual(["err:SYN"]);
    expect(codes({ route: "SID OKIPA TOU STAR" })).toEqual(["err:SYN", "err:SYN"]);
    expect(codes({ route: "OKIPA N0450F350 TOU" })).toEqual(["err:SYN"]);
    expect(codes({ route: "OKIPA DIRECT TOU" })).toEqual(["err:SYN"]);
    expect(codes({ route: "OKIPA, TOU" })).toEqual(["err:SYN"]);
  });

  it("warns on an aerodrome written into the route, a point twice and a route that doubles back", () => {
    expect(codes({ route: "LFBD OKIPA TOU" })).toEqual(["warn:APT"]);
    expect(codes({ route: "OKIPA OKIPA TOU" })).toEqual(["warn:DUP"]);
    expect(codes({ route: "OKIPA DCT BALAN DCT NEBUL" })).toEqual(["warn:GEO"]);
  });

  it("resolves a duplicated name to the candidate nearest the previous point", () => {
    const c = buildRouteCheckCtx({
      waypoints: [...WPTS, { name: "BALAN", lat: 30, lon: 30 }],
      airports: APTS,
      firBounds: FIR,
    });
    expect(codes({ route: "OKIPA DCT BALAN DCT SOFIA" }, c)).toEqual([]);
  });

  it("names a STAR that the loaded ESE knows under another number, neutrally", () => {
    const r = run({ route: "OKIPA TOU AGN7A" });
    expect(r.findings).toEqual([
      { sev: "warn", code: "STAR", msg: "AGN7A differs from your navdata (AGN8A)" },
    ]);
    expect(codes({ route: "OKIPA TOU AGN8A" })).toEqual([]);
  });

  it("flags a route that touches the home FIRs but where nothing resolves", () => {
    expect(codes({ route: "BALOM DCT VAMOS" })).toEqual(["err:PT", "err:PT"]); // between two home airports
    expect(codes({ origin: "LFPG", dest: "LFBO", route: "XYZAB 4800N00200E" })).toContain(
      "warn:PT",
    );
  });
});

describe("routeCheck — levels and formalities", () => {
  it("checks the cruise level without flagging step climbs or low levels", () => {
    expect(codes({ cruiseFL: 0 })).toEqual(["err:RFL"]);
    expect(codes({ cruiseFL: 355 })).toEqual(["warn:RFL"]);
    expect(codes({ cruiseFL: 45 })).toEqual([]);
    expect(codes({ route: "N0450F330 OKIPA TOU" })).toEqual(["warn:RFL"]);
    expect(codes({ route: "N0450F350 OKIPA/N0440F370 TOU" })).toEqual([]);
    expect(run({ flDefaulted: true }).findings[0].msg).toBe(
      "The filed plan had no usable cruise level — FL350 was assumed",
    );
  });

  it("checks the type and the aerodromes", () => {
    expect(codes({ type: "" })).toEqual(["err:TYP"]);
    expect(codes({ type: "A3-20" })).toEqual(["err:TYP"]);
    expect(codes({ origin: "LFB" })).toContain("err:AD");
    expect(codes({ origin: "LFXX", route: "OKIPA TOU" })).toEqual(["warn:AD"]);
    expect(codes({ origin: "EGLL", route: "OKIPA TOU" })).toEqual([]); // foreign: not ours to know
  });

  it("does not judge VFR plans, and says only the syntax was checked without navdata", () => {
    expect(run({ flightRules: "V", route: "garbage" }).status).toBe("vfr");
    expect(run({ route: "VFR LFBD LFBO" }).status).toBe("vfr");
    const bare = buildRouteCheckCtx({});
    expect(run({ route: "OKIPA BALOM TOU" }, bare).status).toBe("unchecked");
    expect(run({ route: "OKIPA DCT DCT TOU" }, bare).status).toBe("err");
    expect(run({ route: "" }, bare).findings).toContainEqual({
      sev: "err",
      code: "RTE",
      msg: "No route",
    });
  });

  it("is 'out' when no point of the route is in the navdata and it never touches the home FIRs", () => {
    expect(run({ origin: "EGLL", dest: "KJFK", route: "CPT UL9 STU" }).status).toBe("out");
  });
});

describe("routeCheck — fplText (paste into the NOP's IFPUV)", () => {
  const now = new Date(Date.UTC(2026, 11, 31, 10, 0));
  it("builds an ICAO FPL: the group, DCT between bare points, tomorrow's DOF, an EET", () => {
    const { text, notes } = fplText(E({ route: "OKIPA TOU AGN8A" }), ctx(), now);
    expect(text).toBe(
      [
        "(FPL-AFR123-IS",
        "-A320/M-SDE3FGHIJ1RWY/LB1",
        "-LFBD1200",
        "-N0450F350 OKIPA DCT TOU AGN8A",
        "-LFBO0017",
        "-PBN/A1B1C1D1L1O1S2 DOF/270101)",
      ].join("\n"),
    );
    expect(notes).toEqual(["Equipment and PBN are placeholders — the pool does not keep them"]);
  });

  it("keeps a filed group, drops the aerodromes at the ends, warns on a long callsign", () => {
    const { text, notes } = fplText(
      E({ callsign: "AFR1234AB", type: "C172", route: "N0110A045 LFBD OKIPA DCT TOU LFBO" }),
      ctx(),
      now,
    );
    expect(text).toContain("-C172/L-");
    expect(text).toContain("-N0110A045 OKIPA DCT TOU\n");
    expect(notes[0]).toBe("AFR1234AB is longer than 7 characters — IFPS will refuse it");
  });
});

// ---------------------------------------------------------------- review ---
// Findings of the 7.13.0 review, each pinned.
describe("routeCheck — real-world route shapes (review)", () => {
  it("reads a SID after the departure aerodrome and a STAR before the arrival one", () => {
    expect(codes({ route: "LFBD OKIP6W OKIPA DCT TOU AGN8A LFBO" })).toEqual([
      "warn:APT",
      "warn:APT",
    ]);
    expect(codes({ route: "N0450F350 LFBD/23 OKIP6W OKIPA TOU" })).toEqual(["err:RWY"]);
    expect(codes({ route: "N0450F350 DCT LGL7A OKIPA DCT TOU" })).toEqual([]);
    expect(codes({ route: "OKIPA TOU AGN7A LFBO" })).toContainEqual("warn:STAR");
  });

  it("judges a coded point like any point: inside the home FIRs only, never as an airway", () => {
    expect(codes({ route: "OKIPA DCT PG267 DCT TOU" })).toEqual(["err:PT"]);
    const r = run({ dest: "LEBL", route: "TOU DCT GAI DCT BL410 DCT VIBOK" });
    expect(r.findings).toEqual([]);
    expect(r.outside).toBe(2);
  });

  it("recognises an ICAO VFR item 15 (N0100VFR) as VFR", () => {
    expect(run({ type: "C172", route: "N0100VFR DCT NE DCT SW" }).status).toBe("vfr");
  });

  it("does not flag the fixes of a route that leaves the home FIRs and comes back", () => {
    // An L-shaped home: the way from ALFA to BRAVO crosses outside it.
    const c = buildRouteCheckCtx({
      waypoints: [
        { name: "ALFA", lat: 45.5, lon: -1 },
        { name: "BRAVO", lat: 43.5, lon: 1.5 },
      ],
      airports: [{ name: "LFXA", lat: 45, lon: -1.5 }],
      firBounds: { LFXX: [...square(43, -2, 46, 0, 0), ...square(43, 0, 44, 2, 1)] },
    });
    const r = checkPoolEntry(E({ origin: "EGLL", dest: "LEBL", route: "ALFA ITALO BRAVO" }), c);
    expect(r.findings).toEqual([]);
    expect(r.outside).toBe(1);
  });

  it("asks only about incorrect routes; formalities and rule-filled gaps stay marked", () => {
    const c = ctx();
    const err = (o: any, rules = false) => routeError(checkPoolEntry(E(o), c), { rules })?.code;
    expect(err({ route: "OKIPA DCT BALOM DCT TOU" })).toBe("PT");
    expect(err({ route: "OKIPA DCT DCT TOU" })).toBe("SYN");
    expect(err({ type: "" })).toBeUndefined(); // × in the pool, but not a route problem
    expect(err({ cruiseFL: 0 })).toBeUndefined();
    expect(err({ route: "" })).toBe("RTE");
    expect(err({ route: "" }, true)).toBeUndefined(); // a rule fills the route from its template
  });
});

describe("fplText — the pool's own route, and honest items 8 and 9 (review)", () => {
  const now = new Date(Date.UTC(2026, 11, 31, 10, 0));
  const item15 = (o: any) => fplText(E(o), ctx(), now).text.split("\n")[3];
  it("keeps every token the local check rejects, so IFPS judges what the pool holds", () => {
    expect(item15({ route: "OKIPA OKIPPA TOU" })).toBe("-N0450F350 OKIPA OKIPPA TOU");
    expect(item15({ route: "SID OKIPA TOU STAR" })).toBe("-N0450F350 SID OKIPA DCT TOU STAR");
    expect(item15({ route: "OKIPA N0450F370 TOU" })).toBe("-N0450F350 OKIPA N0450F370 TOU");
    expect(item15({ route: "LFBD OKIP6W OKIPA TOU LFBO" })).toBe("-N0450F350 OKIP6W OKIPA DCT TOU");
  });

  it("says which aerodromes it left out of the route", () => {
    expect(fplText(E({ route: "LFBD OKIPA TOU LFBO" }), ctx(), now).notes[0]).toBe(
      "LFBD and LFBO left out of the route — aerodromes go in items 13 and 16",
    );
  });

  it("derives item 8 from the flight rules and item 9 from ICAO wake categories", () => {
    const head = (o: any) => fplText(E(o), ctx(), now).text.split("\n").slice(0, 2).join(" ");
    expect(head({ flightRules: "V", type: "C172", route: "VFR" })).toBe(
      "(FPL-AFR123-VG -C172/L-SDE3FGHIJ1RWY/LB1",
    );
    expect(head({ route: "OKIPA TOU VFR" })).toMatch(/^\(FPL-AFR123-YS /);
    expect(head({ type: "B748" })).toContain("-B748/H-");
    expect(head({ type: "A388" })).toContain("-A388/J-");
    expect(head({ type: "P28A" })).toContain("-P28A/L-");
    const { text, notes } = fplText(E({ type: "XY12" }), ctx(), now);
    expect(text).toContain("-XY12/M-");
    expect(notes).toContain("Wake category M assumed for XY12");
  });
});
