// perf.ts — the speed block of a scenario file (7.15.0). Pure.
//
// EuroScope's simulator flies the performance table it has for a type and
// ignores the filed TAS; a scenario file can carry PERFAC / PERFLINE blocks
// that override that table and define types it does not have (manual,
// Scenario File chapter). The blocks come from EuroScope's own
// AircraftPerformance.txt, loaded once in SETUP, and are written as that file
// wrote them. The same table gives each flight plan its cruise TAS, which is
// what PREVIEW flies at and above FL250. Two more things EuroScope reads are
// set per scenario: IASVARIATION (its random speed offset per aircraft) and
// the aircraft field in ICAO form, TYPE/WTC-EQUIPMENT/SURVEILLANCE, from
// which a EuroScope set to ICAO equipment reads RVSM.
//
// PERFLINE:<FL>:<climb IAS>:<cruise IAS>:<descent IAS>:<climb Mach>:
//          <cruise Mach>:<descent Mach>:<max climb rate>:<max descent rate>
// Mach in hundredths (084); a line carries IAS or Mach.

import { ICAO_EQUIPMENT, wtcOf } from "./routeCheck";

/** type -> its block as written: the PERFAC line, then its PERFLINE lines. */
export type PerfTable = Record<string, string[]>;

const PERFLINE = /^PERFLINE:\d{1,3}(:\d{1,5}){8}$/;

export function parsePerformance(text: any): PerfTable {
  const out: PerfTable = {};
  let cur = "";
  for (const raw of String(text ?? "").split(/\r?\n/)) {
    const l = raw.trim();
    if (/^PERFAC:/i.test(l)) {
      // "PERFAC:R44:ROTOR" — the type is the second field; the line is kept whole.
      const t = (l.split(":")[1] || "").trim().toUpperCase();
      cur = /^[A-Z0-9]{2,4}$/.test(t) ? t : "";
      // A type defined twice (the public file has several, B77W among them):
      // the later block replaces the earlier one.
      if (cur) out[cur] = [l];
    } else if (cur && PERFLINE.test(l)) out[cur].push(l);
  }
  for (const t of Object.keys(out)) if (out[t].length < 2) delete out[t];
  return out;
}

// Standard atmosphere, compressibility included. speed.ts has iasToTas and
// machToTas, but iasToTas is the density-ratio shortcut (15 kt high for
// 290 kt at FL250) and both are parity-locked, so the table has its own.
function isa(altFt: number) {
  const h = Math.max(0, altFt) * 0.3048;
  const T = h < 11000 ? 288.15 - 0.0065 * h : 216.65;
  const p =
    h < 11000
      ? 101325 * Math.pow(T / 288.15, 5.25588)
      : 22632.06 * Math.exp(-(h - 11000) / 6341.62);
  return { a: Math.sqrt(1.4 * 287.053 * T) / 0.514444, p }; // speed of sound in kt, pressure in Pa
}
export function tasOfMach(mach: number, altFt: number) {
  return mach * isa(altFt).a;
}
export function tasOfIas(ias: number, altFt: number) {
  const { a, p } = isa(altFt);
  const qc = 101325 * (Math.pow(1 + 0.2 * Math.pow(ias / 661.4786, 2), 3.5) - 1);
  return a * Math.sqrt(5 * (Math.pow(qc / p + 1, 2 / 7) - 1));
}

/** A designator as PREVIEW's reader takes one (src/sim/engine.ts parseScenario):
 *  a letter, then one to three letters or digits. */
const DESIGNATOR = /^[A-Z][A-Z0-9]{1,3}$/;
/** The type a field names: its first part that looks like a designator, so
 *  "b77w", " B738 ", "B738/L" (a suffix typed with the type) and "10/B738"
 *  are B77W and B738; anything else as it is, upper-cased. */
export const perfType = (type: any): string => {
  const parts = String(type ?? "")
    .split("/")
    .map((p) => p.trim().toUpperCase());
  return parts.find((p) => DESIGNATOR.test(p)) ?? parts.join("/");
};
const key = perfType;

/** Cruise TAS (kt) of this type at this altitude (ft), or null: the table lacks the type,
 *  the altitude is not a number, or the row gives no cruise speed or under 40 kt (the public
 *  file's rows for some light types).
 *  Row = the highest one at or below the altitude, the lowest row when under all of them. */
export function perfCruiseTas(perf: PerfTable | null | undefined, type: any, altFt: any) {
  const block = perf?.[key(type)];
  const alt = +altFt;
  if (!block || !Number.isFinite(alt)) return null;
  let row: number[] | null = null;
  for (const l of block.slice(1)) {
    const r = l.split(":").slice(1).map(Number);
    if (row === null || r[0] * 100 <= alt) row = r;
  }
  if (!row) return null;
  const tas = row[2] > 0 ? tasOfIas(row[2], alt) : row[5] > 0 ? tasOfMach(row[5] / 100, alt) : 0;
  return tas >= 40 ? Math.round(tas) : null;
}

/** The blocks of the given types that the table has, each once, in type order. */
export function perfLinesFor(perf: PerfTable | null | undefined, types: any[]): string[] {
  if (!perf) return [];
  const want = [...new Set(types.map(key))].filter((t) => perf[t]).sort();
  return want.flatMap((t) => perf[t]);
}

/** The aircraft's own TAS (drawer: Filed TAS) when a flight plan can file it: 40–999 kt. */
export function ownTas(a: any): number | null {
  const own = a?.tas === "" || a?.tas == null ? NaN : +a.tas;
  return Number.isFinite(own) && own >= 40 && own <= 999 ? Math.round(own) : null;
}

/** The TAS a flight plan files: the aircraft's own `tas`, else the table at its cruise level, else 420. */
export function filedTas(a: any, perf?: PerfTable | null): number {
  return ownTas(a) ?? perfCruiseTas(perf, a?.type, a?.cruiseAlt) ?? 420;
}

/** What the file says of the scenario's speeds, for the plate: the types it flies, those the
 *  table lacks (no block), those of which an aircraft files 420 kt (no own TAS, and the table
 *  lacks the type or gives no cruise speed at its level), and how many aircraft file their
 *  own TAS. */
export function perfCover(aircraft: any[], perf: PerfTable | null | undefined) {
  const all = (aircraft || []).filter(Boolean);
  const list = all.filter((a) => String(a.type ?? "").trim());
  const types = [...new Set(list.map((a) => key(a.type)))].sort();
  const at420 = new Set<string>();
  for (const a of list)
    if (ownTas(a) === null && perfCruiseTas(perf, a.type, a.cruiseAlt) === null)
      at420.add(key(a.type));
  return {
    loaded: !!perf,
    types: types.length,
    aircraft: all.length,
    own: all.filter((a) => ownTas(a) !== null).length,
    missing: perf ? types.filter((t) => !perf[t]) : [],
    at420: types.filter((t) => at420.has(t)),
    // flight plans without a type (a NEW aircraft left untyped): 420 kt unless their own TAS
    untyped420: all.filter((a) => !String(a.type ?? "").trim() && ownTas(a) === null).length,
  };
}

/** IASVARIATION value: a whole number 0–20, or null for "write no line". */
export function iasVariationOf(v: any): number | null {
  if (v === "" || v == null || typeof v === "boolean" || !Number.isFinite(+v)) return null;
  return Math.min(20, Math.max(0, Math.round(+v)));
}

/** The plate's line about perfCover. */
export function perfCoverText(c: ReturnType<typeof perfCover>): string {
  const none = "No performance file loaded in SETUP: the file carries no aircraft performance";
  if (!c.loaded) {
    if (!c.own)
      return "No performance file loaded in SETUP: every flight plan files 420 kt and the file carries no aircraft performance.";
    if (c.own === c.aircraft) return `${none}; every flight plan files its own TAS.`;
    return `${none}; ${c.own === 1 ? "1 flight plan files its" : `${c.own} flight plans file their`} own TAS, the others 420 kt.`;
  }
  const untyped = c.untyped420
    ? ` ${c.untyped420 === 1 ? "A flight plan without a type files" : `${c.untyped420} flight plans without a type file`} 420 kt.`
    : "";
  if (!c.types)
    return `Performance file loaded: the types of the scenario's aircraft will be written.${untyped}`;
  const all = c.types === 1 ? "the one type" : `all ${c.types} types`;
  const low = c.at420.filter((t) => !c.missing.includes(t));
  if (!c.missing.length && !low.length)
    return `Performance and filed TAS written for ${all} of this scenario.${untyped}`;
  const blocks = c.missing.length
    ? `Performance for ${c.types - c.missing.length} of ${c.types} ${c.types === 1 ? "type" : "types"} — not in the loaded file: ${c.missing.map((t) => (c.at420.includes(t) ? `${t} (420 kt)` : t)).join(", ")}.`
    : `Performance written for ${all}.`;
  return low.length
    ? `${blocks} No cruise speed in the table at their level, filed at 420 kt: ${low.join(", ")}.${untyped}`
    : `${blocks}${untyped}`;
}

/**
 * Aircraft field of the $FP line: the bare type, or — only for `icao === true`
 * — the ICAO form TYPE/WTC-EQUIPMENT/SURVEILLANCE (B738/M-SDE3FGHIJ1RWY/LB1).
 * A EuroScope set to ICAO equipment reads RVSM from the W between the dash and
 * the slash; a type the wake table does not know is written M. The ICAO form
 * writes the type as perfType reads it (upper case, without a suffix typed with it);
 * a type with no designator in it is written as it is.
 */
export function aircraftField(type: any, icao?: unknown): string {
  // (as 7.14.0 wrote it, an aircraft without a type included)
  if (icao !== true) return `${type}`;
  // the type as the readers take it: "b77w " or "B738/L" would put the suffix first;
  // a text with no designator in it ("B77W-300ER") cannot take the ICAO form
  const t = perfType(type);
  if (!DESIGNATOR.test(t)) return `${type}`;
  return `${t}/${wtcOf(t) ?? "M"}-${ICAO_EQUIPMENT}`;
}
