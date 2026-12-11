// PREVIEW's MAPS menu — the pure part: which maps of a unit are drawn, and
// what is kept of the user's choice (src/sim/cofrance.ts). Made-up units.
import { describe, it, expect } from "vitest";
import {
  buildUnits,
  layersFor,
  layerLabel,
  readPicks,
  shownLayers,
  switchLayers,
  unitId,
  type MapLayer,
} from "../src/sim/cofrance";

const MANIFEST = {
  version: 1,
  LFXX: ["Coastlines"],
  LFAA: {
    _maps: ["0_Fond", "Limites_VFR", "Routes"],
    LFAB: [
      "0_Base",
      "1_Base_TMA",
      "2_Night-Procedures",
      "3_FIX_Names",
      "4_VFR_Points",
      "5_Frequencies",
    ],
  },
};
const units = buildUnits(MANIFEST);
const app = units.find((u) => u.key === "LFAB")!;
const acc = units.find((u) => u.key === "_maps")!;
const layers = layersFor(app);
const path = (name: string) => layers.find((l) => l.name === name)!.path;
const names = (on: Set<string>) => layers.filter((l) => on.has(l.path)).map((l) => l.name);

describe("the maps of a unit", () => {
  it("come with CoFrance's default: coastlines, the base maps, TMA, procedures and names — not VFR, night", () => {
    expect(layers.map((l) => `${l.on ? "+" : "-"}${l.name}`)).toEqual([
      "+Coastlines",
      "+0_Base",
      "+1_Base_TMA",
      "-2_Night-Procedures",
      "+3_FIX_Names",
      "-4_VFR_Points",
      "-5_Frequencies",
    ]);
    // the ACC's own maps are all on unless named otherwise
    expect(layersFor(acc).map((l) => `${l.on ? "+" : "-"}${l.name}`)).toEqual([
      "+Coastlines",
      "+0_Fond",
      "-Limites_VFR",
      "+Routes",
    ]);
  });
  it("each unit has an id of its own, and a map a readable name", () => {
    expect(unitId(app)).toBe("LFAA/LFAB");
    expect(unitId(acc)).toBe("LFAA/_maps");
    expect(new Set(units.map(unitId)).size).toBe(units.length);
    expect(layerLabel("2.1_EGA_Paris-CDG-Trackmiles-Procedures")).toBe(
      "2.1 EGA Paris-CDG-Trackmiles-Procedures",
    );
  });
});

describe("shownLayers — the default unless the user chose otherwise", () => {
  it("with no choice, the default", () => {
    const dflt = ["Coastlines", "0_Base", "1_Base_TMA", "3_FIX_Names"];
    expect(names(shownLayers(layers))).toEqual(dflt);
    expect(names(shownLayers(layers, null))).toEqual(dflt);
    expect(names(shownLayers(layers, {}))).toEqual(dflt);
  });
  it("a choice switches a map on or off; the others stay as by default", () => {
    const pick = { [path("4_VFR_Points")]: true, [path("0_Base")]: false };
    expect(names(shownLayers(layers, pick))).toEqual([
      "Coastlines",
      "1_Base_TMA",
      "3_FIX_Names",
      "4_VFR_Points",
    ]);
  });
  it("a choice about a map the unit does not have, or one that is not true or false, counts for nothing", () => {
    const junk: any = { "LFZZ/Gone": true, [path("0_Base")]: "no", [path("1_Base_TMA")]: 0 };
    expect(names(shownLayers(layers, junk))).toEqual(names(shownLayers(layers)));
  });
});

describe("switchLayers — the choice after a switch, kept as what differs from the default", () => {
  it("switching a map on that is off by default is kept; switching it back is forgotten", () => {
    const one = switchLayers(layers, undefined, [path("4_VFR_Points")], true);
    expect(one).toEqual({ [path("4_VFR_Points")]: true });
    expect(switchLayers(layers, one, [path("4_VFR_Points")], false)).toEqual({});
    // a switch to what the default already says keeps nothing
    expect(switchLayers(layers, undefined, [path("0_Base")], true)).toEqual({});
    expect(switchLayers(layers, undefined, [path("4_VFR_Points")], false)).toEqual({});
  });
  it("earlier switches stay", () => {
    const one = switchLayers(layers, null, [path("4_VFR_Points")], true);
    const two = switchLayers(layers, one, [path("0_Base")], false);
    expect(two).toEqual({ [path("4_VFR_Points")]: true, [path("0_Base")]: false });
    expect(names(shownLayers(layers, two))).toEqual([
      "Coastlines",
      "1_Base_TMA",
      "3_FIX_Names",
      "4_VFR_Points",
    ]);
  });
  it("ALL and NONE are a switch of every map", () => {
    const every = layers.map((l) => l.path);
    const all = switchLayers(layers, undefined, every, true);
    expect(shownLayers(layers, all).size).toBe(layers.length);
    // only the maps that are off by default are in it
    expect(Object.keys(all).sort()).toEqual(
      layers
        .filter((l) => !l.on)
        .map((l) => l.path)
        .sort(),
    );
    const none = switchLayers(layers, all, every, false);
    expect(shownLayers(layers, none).size).toBe(0);
    expect(Object.keys(none).sort()).toEqual(
      layers
        .filter((l) => l.on)
        .map((l) => l.path)
        .sort(),
    );
  });
  it("a map the unit no longer has is dropped from the choice, and one it does not have cannot be switched", () => {
    const stale = { "LFAA/LFAB/Gone": true, [path("0_Base")]: false };
    expect(switchLayers(layers, stale, [path("5_Frequencies")], true)).toEqual({
      [path("0_Base")]: false,
      [path("5_Frequencies")]: true,
    });
    expect(switchLayers(layers, undefined, ["LFZZ/Nowhere"], true)).toEqual({});
  });
  it("leaves what it is given alone", () => {
    const pick = Object.freeze({ [path("0_Base")]: false });
    const frozen: MapLayer[] = layers.map((l) => Object.freeze({ ...l }));
    switchLayers(Object.freeze(frozen) as MapLayer[], pick, [path("0_Base")], true);
    expect(pick).toEqual({ [path("0_Base")]: false });
  });
});

describe("readPicks — what storage gives back", () => {
  it("keeps unit -> map -> true / false", () => {
    const stored = { "LFAA/LFAB": { "LFAA/LFAB/0_Base": false, "LFAA/LFAB/4_VFR_Points": true } };
    expect(readPicks(stored)).toEqual(stored);
    expect(readPicks(JSON.parse(JSON.stringify(stored)))).toEqual(stored);
  });
  it("and nothing else, whatever is in there", () => {
    for (const junk of [null, undefined, "x", 5, true, [], [{ a: true }]])
      expect(readPicks(junk)).toEqual({});
    expect(
      readPicks({
        a: null,
        b: "x",
        c: [true],
        d: { p: "yes", q: 1, r: null },
        e: { p: true, q: "no" },
        f: {},
      }),
    ).toEqual({ e: { p: true } });
  });
});
