// checks.ts — what the PREVIEW tray lists under CHECKS: the engine's lint,
// with one adjustment for real en-route sessions.
//
// A filed route runs on long after the flight has left the sector package
// (Italy, the ocean, a US arrival), and the engine reports each of those
// points as an error — 96 rows on a real Reims session, none of them a fault
// of the scenario. Here, points that cannot be resolved AFTER the last point
// the sector file knows are grouped into one note per aircraft. A point that
// fails between two known ones stays an error, and a route where nothing
// resolves at all is one error, not one per point.
//
// The engine is untouched: it stays the line-for-line port of engine.js.
import { lint, type Nav } from "./engine";

// A speed and level group — the engine skips these, so they never resolve.
const GROUP = /^[NKM]\d{3,4}[FASM]\d{3,4}$/;

/**
 * Split a route's unresolved tokens: `head` fail before a point that resolves
 * (real faults), `tail` come after the last one — the route beyond the sector
 * file. Airways and speed/level groups between tail points do not end the tail.
 * A route with no resolved point at all has no "beyond": everything is `tail`,
 * and the callers show it as one fault.
 */
export function splitUnresolved(ac: any, route: any): { head: any[]; tail: any[] } {
  const un: any[] = (route && route.unresolved) || [];
  if (!un.length) return { head: [], tail: [] };
  if (!route.pts || !route.pts.length) return { head: [], tail: un };
  const U = new Set(un.map((u) => u.name)),
    S = new Set(((route && route.skipped) || []).map((s: any) => s.name));
  const toks: any[] = (ac && ac.routeTokens) || [];
  let n = 0;
  for (let k = toks.length - 1; k >= 0; k--) {
    const name = toks[k].name;
    if (U.has(name)) n++;
    else if (!S.has(name) && !GROUP.test(name)) break;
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
    const { head, tail } = splitUnresolved(scn.aircraft[i], r);
    tails.push(tail);
    return { ...r, unresolved: head };
  });
  const out = lint(scn, nav, shown);
  scn.aircraft.forEach((a: any, i: number) => {
    const tail = tails[i];
    // lint says nothing about the route of an aircraft it could not place
    if (!tail.length || !isFinite(a.lat) || !isFinite(a.lon)) return;
    const pts = routes[i].pts,
      names = tail.map((u) => u.name);
    if (!pts.length)
      out.push({
        level: "error",
        idx: i,
        cs: a.callsign,
        msg: `None of the route's ${names.length} point${names.length === 1 ? " is" : "s are"} in the sector file (${some(names)}): it flies straight ahead.`,
      });
    else
      out.push({
        level: "info",
        idx: i,
        cs: a.callsign,
        msg: `Route goes on outside the sector file after ${pts[pts.length - 1].name}: ${some(names)}.`,
      });
  });
  return out;
}
