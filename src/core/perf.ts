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

const key = (type: any) =>
  String(type ?? "")
    .trim()
    .toUpperCase();

/** Cruise TAS (kt) of this type at this altitude (ft), or null when the table lacks the type.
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

/** The TAS a flight plan files: the aircraft's own `tas`, else the table at its cruise level, else 420. */
export function filedTas(a: any, perf?: PerfTable | null): number {
  const own = a?.tas === "" || a?.tas == null ? NaN : +a.tas;
  if (Number.isFinite(own) && own >= 40 && own <= 999) return Math.round(own);
  return perfCruiseTas(perf, a?.type, a?.cruiseAlt) ?? 420;
}

/** IASVARIATION value: a whole number 0–20, or null for "write no line". */
export function iasVariationOf(v: any): number | null {
  if (v === "" || v == null || typeof v === "boolean" || !Number.isFinite(+v)) return null;
  return Math.min(20, Math.max(0, Math.round(+v)));
}

/**
 * Aircraft field of the $FP line: the bare type, or — only for `icao === true`
 * — the ICAO form TYPE/WTC-EQUIPMENT/SURVEILLANCE (B738/M-SDE3FGHIJ1RWY/LB1).
 * A EuroScope set to ICAO equipment reads RVSM from the W between the dash and
 * the slash; a type the wake table does not know is written M.
 */
export function aircraftField(type: any, icao?: unknown): string {
  const t = String(type ?? "");
  return icao === true ? `${t}/${wtcOf(t) ?? "M"}-${ICAO_EQUIPMENT}` : t;
}
