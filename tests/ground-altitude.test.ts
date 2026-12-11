// GROUND and the scenario's airport altitude: GENERATE brings AIRPORT ALTITUDE
// to the elevation its traffic stands at when the value is not the mentor's
// own (src/deck/GroundSection.tsx — generateGround, followsField). Nothing
// here touches the generators: buildGroundAircraft is called as the tray
// calls it.
import { describe, it, expect } from "vitest";
import { generateGround, followsField, fieldOnBoard } from "../src/deck/GroundSection";
import { AIRPORTS, defaultGroundConfig } from "../src/core/ground";
import { defaultScenario, emptyAc } from "../src/core/model";
import { generateSweatbox } from "../src/core/generateSweatbox";
import { parseScenario, resolveRoute } from "../src/sim/engine";
import { checks, grounded } from "../src/sim/checks";

// A slot as the deck holds it: the blank scenario, a controller, GROUND's picker.
const slot = (o: any = {}): any => ({
  ...defaultScenario(),
  name: "LFLL_GND",
  controllers: [{ callsign: "LFLL_GND", freq: "121.830" }],
  ...o,
});
const at = (airport: string) => ({ ...defaultGroundConfig(), airport });
const gen = (sc: any) => generateGround(sc, [], [], {});
const exported = (sc: any) => generateSweatbox(sc, [], { initPseudoPilot: "LFLL_GND" });
const altLine = (text: string) => text.split("\n").find((l) => l.startsWith("AIRPORT_ALT"));
const altitudes = (text: string) => [
  ...new Set(parseScenario(text).aircraft.map((a: any) => a.alt)),
];
// PREVIEW's file-level warning about AIRPORT_ALT (src/sim/checks.ts).
const previewRows = (text: string) => {
  const scn = parseScenario(text);
  const routes = scn.aircraft.map((a: any) => resolveRoute(a, null, scn));
  return checks(scn, null, routes).filter((r: any) => /AIRPORT_ALT/.test(r.msg));
};

describe("GENERATE on a fresh slot", () => {
  it("the blank scenario's airport altitude is 0, and LFLL parks at 821 ft", () => {
    expect(slot().airportAlt).toBe(0);
    expect(AIRPORTS.LFLL.elevation).toBe(821);
  });

  it("sets the airport altitude to the elevation the traffic stands at", () => {
    const r = gen(slot());
    expect(r.errors).toEqual([]);
    expect(r.aircraft.length).toBeGreaterThan(0);
    expect(r.alt).toEqual({ was: 0, now: 821, elev: 821, set: true });
    expect(r.scenario.airportAlt).toBe(821);
    const text = exported(r.scenario);
    expect(altLine(text)).toBe("AIRPORT_ALT:821.0");
    expect(altitudes(text)).toEqual([821]);
  });

  it("…so PREVIEW has nothing to say about AIRPORT_ALT, and holds the traffic on the ground", () => {
    const text = exported(gen(slot()).scenario);
    expect(previewRows(text)).toEqual([]);
    expect(grounded(parseScenario(text)).every(Boolean)).toBe(true);
  });

  it("the same at every field GROUND knows", () => {
    for (const icao of Object.keys(AIRPORTS)) {
      const r = gen(slot({ groundConfig: at(icao) }));
      expect(r.scenario.airportAlt).toBe(AIRPORTS[icao].elevation);
      expect(altLine(exported(r.scenario))).toBe(
        `AIRPORT_ALT:${AIRPORTS[icao].elevation.toFixed(1)}`,
      );
    }
  });

  it("does not mutate the scenario it was given", () => {
    const sc = slot();
    const before = JSON.stringify(sc);
    gen(sc);
    expect(JSON.stringify(sc)).toBe(before);
  });
});

describe("an airport altitude that was already set is the mentor's", () => {
  it("another field's value is kept, and reported as kept", () => {
    // An LFPG approach slot (392 ft) to which LFLL ground traffic is added.
    const r = gen(slot({ airportAlt: 392 }));
    expect(r.alt).toEqual({ was: 392, now: 392, elev: 821, set: false });
    expect(r.scenario.airportAlt).toBe(392);
    const text = exported(r.scenario);
    expect(altLine(text)).toBe("AIRPORT_ALT:392.0");
    expect(altitudes(text)).toEqual([821]);
    // PREVIEW still names the mismatch.
    expect(previewRows(text)).toHaveLength(1);
  });

  it("a value a foot off the table is kept too", () => {
    for (const mine of [820, 822, 821.5, 800]) {
      const r = gen(slot({ airportAlt: mine }));
      expect([r.alt!.set, r.scenario.airportAlt]).toEqual([false, mine]);
    }
  });

  it("the field's own elevation is left as it is (nothing to set)", () => {
    const r = gen(slot({ airportAlt: 821 }));
    expect(r.alt).toEqual({ was: 821, now: 821, elev: 821, set: false });
    expect(r.scenario.airportAlt).toBe(821);
  });

  it("a negative or below-field value is a value, not 'unset'", () => {
    for (const mine of [-11, 73])
      expect(gen(slot({ airportAlt: mine })).scenario.airportAlt).toBe(mine);
  });
});

describe("generating again", () => {
  it("at the same field changes nothing about the altitude", () => {
    const once = gen(slot()).scenario;
    const twice = gen(once);
    expect(twice.alt).toEqual({ was: 821, now: 821, elev: 821, set: false });
    expect(twice.scenario.airportAlt).toBe(821);
  });

  it("at another field: the altitude followed the old field, so it follows the new one", () => {
    const lyon = gen(slot()).scenario;
    expect(lyon.airportAlt).toBe(821);
    const r = gen({ ...lyon, groundConfig: at("LFBO") });
    expect(r.alt).toEqual({ was: 821, now: 499, elev: 499, set: true });
    const text = exported(r.scenario);
    expect(altLine(text)).toBe("AIRPORT_ALT:499.0");
    expect(altitudes(text)).toEqual([499]);
    expect(previewRows(text)).toEqual([]);
  });

  it("…also when the mentor had typed that field's elevation themselves", () => {
    // 392 kept on the first GENERATE, then set to 821 in SETUP (or with the key).
    const lyon = { ...gen(slot({ airportAlt: 392 })).scenario, airportAlt: 821 };
    expect(gen({ ...lyon, groundConfig: at("LFML") }).scenario.airportAlt).toBe(73);
  });

  it("at another field with a value that was never the old field's: kept", () => {
    const lyon = gen(slot({ airportAlt: 392 })).scenario;
    const r = gen({ ...lyon, groundConfig: at("LFBO") });
    expect(r.alt).toEqual({ was: 392, now: 392, elev: 499, set: false });
  });

  it("after CLEAR GROUND there is no field to follow: the value is kept", () => {
    const lyon = gen(slot()).scenario;
    const cleared = { ...lyon, aircraft: lyon.aircraft.filter((a: any) => !a.groundMeta) };
    const r = gen({ ...cleared, groundConfig: at("LFBO") });
    expect(r.alt).toEqual({ was: 821, now: 821, elev: 499, set: false });
  });
});

describe("the rest of GENERATE is what it was", () => {
  const flying = { ...emptyAc(), callsign: "AFR1", type: "A320", start: 4 };

  it("other traffic stays, ground traffic is replaced, the board is sorted by start", () => {
    const first = gen(slot({ aircraft: [flying] }));
    const n = first.aircraft.length;
    expect(first.scenario.aircraft).toHaveLength(n + 1);
    const second = gen(first.scenario);
    expect(second.scenario.aircraft).toHaveLength(second.aircraft.length + 1);
    expect(second.scenario.aircraft.filter((a: any) => !a.groundMeta)).toEqual([flying]);
    const starts = second.scenario.aircraft.map((a: any) => +a.start || 0);
    expect(starts).toEqual([...starts].sort((x, y) => x - y));
    // The ground aircraft on the board are the ones this GENERATE built.
    expect(new Set(second.scenario.aircraft.filter((a: any) => a.groundMeta))).toEqual(
      new Set(second.aircraft),
    );
  });

  it("an airborne aircraft on the board does not make its altitude the field's", () => {
    // emptyAc() flies at 18000 ft; it is no ground traffic to follow.
    expect(fieldOnBoard([flying])).toBe(null);
    expect(gen(slot({ aircraft: [flying], airportAlt: 392 })).scenario.airportAlt).toBe(392);
  });

  it("a failed generation changes nothing, the altitude included", () => {
    const sc = slot({ groundConfig: at("XXXX") });
    const r = gen(sc);
    expect(r.errors).toEqual(["Unknown airport: XXXX"]);
    expect(r.scenario).toBe(sc);
    expect(r.alt).toBe(null);
  });
});

describe("followsField and fieldOnBoard", () => {
  it("unset (0, empty, missing) follows; the same value has nothing to follow", () => {
    for (const unset of [0, "", null, undefined, "0"]) expect(followsField(unset, 821)).toBe(true);
    expect(followsField(821, 821)).toBe(false);
    expect(followsField(0, 0)).toBe(false);
  });
  it("a set value follows only when it is the replaced field's elevation", () => {
    expect(followsField(392, 821)).toBe(false);
    expect(followsField(392, 821, AIRPORTS.LFBO)).toBe(false);
    expect(followsField(499, 821, AIRPORTS.LFBO)).toBe(true);
    expect(followsField("499", 821, AIRPORTS.LFBO)).toBe(true);
  });
  it("the field on the board is that of its ground traffic", () => {
    expect(fieldOnBoard([])).toBe(null);
    expect(fieldOnBoard(undefined as any)).toBe(null);
    expect(fieldOnBoard(gen(slot({ groundConfig: at("LFML") })).scenario.aircraft)).toBe(
      AIRPORTS.LFML,
    );
    // Ground traffic whose field GROUND no longer knows is not a field to follow.
    expect(fieldOnBoard([{ groundMeta: { airport: "ZZZZ" } }])).toBe(null);
  });
});
