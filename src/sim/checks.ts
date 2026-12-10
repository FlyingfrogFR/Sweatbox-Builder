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
// The engine is untouched: it stays the line-for-line port of engine.js.
import { lint, type Nav } from "./engine";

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
  const out = lint(scn, nav, shown);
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
