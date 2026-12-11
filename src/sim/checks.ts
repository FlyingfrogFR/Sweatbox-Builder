// checks.ts — what the PREVIEW tray lists under CHECKS: the engine's lint,
// with one adjustment for real en-route sessions. It also holds the tray's
// rule for which aircraft start on the ground (grounded), since that rule
// decides what CHECKS says about them.
//
// A filed route runs on long after the flight has left the sector package
// (Italy, the ocean, a US arrival), and the engine reports each of those
// points as an error — 96 rows on a real Reims session, none of them a fault
// of the scenario. Here, points that cannot be resolved AFTER the last point
// the sector file knows are grouped into one note per aircraft — but only for
// a flight that really leaves the file: its destination is not one of the
// file's airports. For a flight that lands inside the file every unresolved
// point stays the engine's error (a misspelt last fix must not turn into a
// note). A point that fails between two known ones stays an error, and a
// route where nothing resolves at all is one error, not one per point.
//
// Two of the engine's rows are about the deck's own, deliberate output and
// are left out (PREVIEW only ever replays what the deck writes):
// - "Spawns 1.0 NM from X. Keep at least 1 NM…" — 1 NM is the deck's minimum
//   and default pre-entry offset. Written with seven decimals it reads back
//   as 0.999996 about half the time, and the engine's "< 1" calls that an
//   error. The row goes when the distance it prints is 1.0 — after the two
//   things it stood in for have been looked at: the engine stops at the
//   first route point under 1 NM, so the next two are measured here, and it
//   skips its heading check under 1 NM, so that check is run here.
// - "Spawn heading 118° but B bears 79°" — the deck aims a spawn at the fix
//   AFTER its spawn fix (generateSweatbox, parity-locked), so every route
//   that bends at the spawn fix gets this warning and nothing can be done
//   about it. The row goes when the heading points at the second route point
//   and the first one is still ahead; a heading that points nowhere on the
//   route, or away from a first point left behind (a sim route not trimmed
//   to its spawn fix), is still reported.
//
// And nothing is said about the route of an aircraft that starts on the field
// (grounded(), below): PREVIEW holds it where it stands, so the rows about
// how it would fly off — and about a route nobody watches it fly — go, and
// the engine's "may treat it as on the ground" warning becomes a note.
//
// The engine is untouched: it stays the line-for-line port of engine.js.
import { lint, bearing, angDiff, distNM, type Nav } from "./engine";
import { AIRPORTS } from "../core/ground";

const AT_MINIMUM = /^Spawns 1\.0 NM from /,
  SPAWN_HEADING = /^Spawn heading /;
const bearingTo = (a: any, p: any) => bearing(a.lat, a.lon, p.lat, p.lon);
/** The deck's own aim: at the second route point, the first one still ahead. */
function deckAimed(a: any, pts: any[]): boolean {
  return (
    pts.length > 1 &&
    isFinite(a.hdg) &&
    Math.abs(angDiff(a.hdg, bearingTo(a, pts[1]))) <= 3 &&
    Math.abs(angDiff(a.hdg, bearingTo(a, pts[0]))) < 150
  );
}
/** A lint row as the tray lists it: itself, another row in its place, or null. */
function forDeck(row: any, scn: any, routes: any[]): any | null {
  if (!(row.idx >= 0)) return row;
  const a = scn.aircraft[row.idx],
    pts: any[] = (routes[row.idx] && routes[row.idx].pts) || [];
  if (SPAWN_HEADING.test(row.msg)) return deckAimed(a, pts) ? null : row;
  if (!AT_MINIMUM.test(row.msg) || !pts.length) return row;
  for (let k = 0; k < Math.min(3, pts.length); k++) {
    const d = distNM(a.lat, a.lon, pts[k].lat, pts[k].lon);
    if (d < 1 && d.toFixed(1) !== "1.0")
      return {
        ...row,
        msg: `Spawns ${d.toFixed(1)} NM from ${pts[k].name}. Keep at least 1 NM or EuroScope may turn it north.`,
      };
  }
  if (isFinite(a.hdg) && distNM(a.lat, a.lon, pts[0].lat, pts[0].lon) < 1) {
    const brg = bearingTo(a, pts[0]),
      off = Math.abs(angDiff(a.hdg, brg));
    if (off > 30 && !deckAimed(a, pts))
      return {
        ...row,
        level: "warn",
        msg: `Spawn heading ${Math.round(a.hdg)}° but ${pts[0].name} bears ${Math.round(brg)}° (${Math.round(off)}° off).`,
      };
  }
  return null;
}

// ---------- ground traffic ----------
// The engine has no ground model: flown, an aircraft parked on a stand leaves
// it at 250 kt at its start time, loses separation with the next stand and
// collects route warnings. So an aircraft that starts ON THE FIELD is not
// flown at all — the tray draws it where it starts and gives it no track.
//
// The test is the altitude alone, and a narrow one: at or below a field's
// elevation plus ON_FIELD_FT. Why not something wider:
// - The tray's own "dep" class (near an ILS line, below 8000 ft) and the
//   engine's band ("Spawns at … near the field … may treat it as on the
//   ground", under AIRPORT_ALT + 1000) both hold airborne departures. The
//   deck starts them low: a hand-made departure defaults to 1200 ft
//   (emptyAc(true)), 808 ft above LFPG, and a rule's departures start at
//   their spawn fix at the rule's SPAWN ALT. Either test would freeze them.
// - What GROUND writes is the elevation itself, to the foot (core/ground.ts,
//   `alt: elev`). 100 ft takes an elevation typed a little differently in
//   SETUP and leaves some 700 ft to the lowest departure the deck writes by
//   default.
//
// Two elevations count as "a field's":
// - AIRPORT_ALT, the scenario's own, wherever the aircraft is.
// - The elevation GROUND parks at, for an aircraft within 5 NM of the field
//   it leaves from or lands at (measured from the field's first stand in
//   GROUND's table). SETUP's altitude and GROUND's are two numbers. GENERATE
//   brings the first to the second only when it was never set (GroundSection,
//   followsField), so they still differ in a slot generated before that, one
//   set for another field, or one edited since — AIRPORT_ALT:0.0 with the
//   traffic parked at 821 ft — and that traffic is no less parked. The
//   mismatch is reported once per field (fieldRows) instead of being flown.
export const ON_FIELD_FT = 100;
const FIELD_NM = 5;
const atOrBelow = (a: any, elev: any) =>
  elev != null && isFinite(elev) && a.alt <= +elev + ON_FIELD_FT;
/** The GROUND field (core/ground.ts) this aircraft stands on, if any. */
function groundField(a: any): any | null {
  for (const icao of [a.origin, a.dest]) {
    const apt = icao && AIRPORTS[icao],
      at = apt && (apt.fallbackStands || [])[0];
    if (at && atOrBelow(a, apt.elevation) && distNM(a.lat, a.lon, at.lat, at.lon) < FIELD_NM)
      return apt;
  }
  return null;
}
/** Per aircraft: does it start on the field? (Why this test: see above.) */
export function grounded(scn: any): boolean[] {
  return scn.aircraft.map(
    (a: any) =>
      isFinite(a.lat) &&
      isFinite(a.lon) &&
      isFinite(a.alt) &&
      (atOrBelow(a, scn.airportAlt) || !!groundField(a)),
  );
}
/** One warning per GROUND field whose traffic stands above AIRPORT_ALT: the
 *  file's own row (idx -1), not one per aircraft. */
function fieldRows(scn: any, held: boolean[]): any[] {
  const by = new Map<string, number>();
  scn.aircraft.forEach((a: any, i: number) => {
    if (!held[i] || atOrBelow(a, scn.airportAlt)) return;
    const apt = groundField(a);
    if (apt) by.set(apt.icao, (by.get(apt.icao) || 0) + 1);
  });
  const alt =
    scn.airportAlt != null && isFinite(scn.airportAlt) ? `is ${+scn.airportAlt}` : "is not set";
  return [...by].map(([icao, n]) => ({
    level: "warn",
    idx: -1,
    cs: "",
    msg: `${n} aircraft stand${n === 1 ? "s" : ""} on ${icao}, elevation ${AIRPORTS[icao].elevation} ft, but AIRPORT_ALT ${alt}. Set AIRPORT ALTITUDE in SETUP to ${AIRPORTS[icao].elevation}: EuroScope takes the field's elevation from that line.`,
  }));
}
// What the engine still says about the route of an aircraft it was given no
// route for: both rows are about flying it.
const NOT_FLOWN = /^(No simulated route|REQALT fix )/;
const NO_ROUTE = { pts: [], unresolved: [], dupes: [], skipped: [] };
// "Spawns at 821 ft near the field (elevation 821 ft). EuroScope may treat it
// as on the ground." (only with ILS lines.)
const NEAR_FIELD = /^Spawns at /;

/**
 * Split a route's unresolved tokens: `head` are faults, `tail` is the route
 * beyond the sector file.
 * - `tail` are the tokens after the last one that put a point on the route.
 *   Tokens the engine passes over without a point (airways it skips, speed
 *   and level groups, an airport that is not the last token, a STAR none of
 *   whose points is known) do not end the tail.
 * - With `nav`, a flight whose destination is in the sector file has no tail:
 *   it never leaves the file, so all of its unresolved tokens are `head`.
 * - A route with no resolved point at all has no "beyond": everything is
 *   `tail`, and the callers show it as one fault.
 *
 * Written for the navdata the deck builds (navFromDeck): it carries no airway
 * data, so every unresolved token is a point "not in the sector file". With a
 * nav that does carry airways, an airway that "does not join the fixes around
 * it" would be grouped with the points and lose its own reason.
 */
export function splitUnresolved(
  ac: any,
  route: any,
  nav?: Nav | null,
): { head: any[]; tail: any[] } {
  const un: any[] = (route && route.unresolved) || [];
  if (!un.length) return { head: [], tail: [] };
  const pts: any[] = (route && route.pts) || [];
  if (!pts.length) return { head: [], tail: un };
  const dest = String((ac && ac.dest) || "").toUpperCase();
  if (nav && dest && nav.airports.has(dest)) return { head: un, tail: [] };
  const U = new Set(un.map((u) => u.name)),
    P = new Set<string>();
  for (const p of pts) {
    P.add(p.name);
    if (p.via) P.add(p.via);
  }
  const toks: any[] = (ac && ac.routeTokens) || [];
  let n = 0;
  for (let k = toks.length - 1; k >= 0; k--) {
    const name = toks[k].name;
    if (U.has(name)) n++;
    else if (P.has(name)) break;
  }
  n = Math.min(n, un.length);
  return { head: un.slice(0, un.length - n), tail: un.slice(un.length - n) };
}

const some = (names: string[]) =>
  names.slice(0, 6).join(" ") + (names.length > 6 ? ` +${names.length - 6}` : "");

/** The tray's CHECKS rows: lint, with each route's tail grouped (see above). */
export function checks(scn: any, nav: Nav | null, routes: any[]) {
  // An aircraft on the field: its callsign, position line, flight plan,
  // squawk and pseudo-pilot rows stay.
  // - Every row about its route goes — the spawn against the first route
  //   point (distance, heading, 1 NM), points the sector file does not know,
  //   airways, long legs, REQALT, "flies straight ahead": PREVIEW does not
  //   fly that route, and GROUND's own placeholder ("DCT LFBD") is not a
  //   fault the mentor can act on. lint is handed no route for it (below);
  //   the two rows it still writes are taken out here.
  // - "EuroScope may treat it as on the ground" is a note, not a warning:
  //   the scope already shows it standing, and in a ground session that is
  //   the intent. For an aircraft that flies here, inside the engine's
  //   1000 ft band, it stays the warning it was.
  const held = grounded(scn);
  const onField = (row: any) => {
    if (!(row.idx >= 0) || !held[row.idx]) return row;
    if (NOT_FLOWN.test(row.msg)) return null;
    return NEAR_FIELD.test(row.msg) ? { ...row, level: "info" } : row;
  };
  // lint lists the file's rows, then each aircraft's in turn: the sort keeps
  // the rows added here with the others of their kind (it is stable).
  const inOrder = (out: any[]) =>
    [...out, ...fieldRows(scn, held)].sort((x: any, y: any) => x.idx - y.idx);
  if (!nav) return inOrder(lint(scn, nav, routes).map(onField).filter(Boolean));
  const tails: any[][] = [];
  const shown = routes.map((r, i) => {
    if (held[i]) {
      tails.push([]);
      return NO_ROUTE;
    }
    const { head, tail } = splitUnresolved(scn.aircraft[i], r, nav);
    tails.push(tail);
    return { ...r, unresolved: head };
  });
  const out = lint(scn, nav, shown)
    .map(onField)
    .filter(Boolean)
    .map((row: any) => forDeck(row, scn, routes))
    .filter(Boolean);
  scn.aircraft.forEach((a: any, i: number) => {
    const tail = tails[i];
    // lint says nothing about the route of an aircraft it could not place
    if (!tail.length || !isFinite(a.lat) || !isFinite(a.lon)) return;
    const pts = routes[i].pts,
      names = tail.map((u) => u.name),
      n = names.length;
    if (!pts.length)
      out.push({
        level: "error",
        idx: i,
        cs: a.callsign,
        msg: `None of the route's ${n} point${n === 1 ? " is" : "s are"} in the sector file (${some(names)}): it flies straight ahead.`,
      });
    else
      out.push({
        level: "info",
        idx: i,
        cs: a.callsign,
        msg: `${n} point${n === 1 ? "" : "s"} after ${pts[pts.length - 1].name} ${n === 1 ? "is" : "are"} not in the sector file${a.dest ? `, on the way to ${a.dest}` : ""}: ${some(names)}.`,
      });
  });
  return inOrder(out);
}
