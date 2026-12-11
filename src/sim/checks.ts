// checks.ts — what the PREVIEW tray lists under CHECKS: the engine's lint,
// with one adjustment for real en-route sessions.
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
// The engine is untouched: it stays the line-for-line port of engine.js.
import { lint, bearing, angDiff, distNM, type Nav } from "./engine";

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
  if (!nav) return lint(scn, nav, routes);
  const tails: any[][] = [];
  const shown = routes.map((r, i) => {
    const { head, tail } = splitUnresolved(scn.aircraft[i], r, nav);
    tails.push(tail);
    return { ...r, unresolved: head };
  });
  const out = lint(scn, nav, shown)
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
  // lint lists the file's rows, then each aircraft's in turn: keep an
  // aircraft's grouped row with its others (the sort is stable).
  return out.sort((x: any, y: any) => x.idx - y.idx);
}
