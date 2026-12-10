// navFromDeck.ts — the deck's navdata arrays → the preview engine's `nav`.
// The PREVIEW tray uses the navdata the deck already holds; it never loads the
// sector file again.
import { emptyNav, addFix } from "./engine";

// deck arrays → engine nav. waypoints: {name, lat, lon, type: "FIXES"|"VOR"|"NDB"},
// airports: {name, lat, lon}, runways: {ident1, ident2, hdg1, hdg2, lat1, lon1, lat2, lon2, airport},
// stars: {airport, runway, name, waypoints: string[]}.
export function navFromDeck(waypoints: any[], airports: any[], runways: any[], stars: any[]) {
  const nav = emptyNav();
  for (const w of waypoints || [])
    if (addFix(nav, w.name, w.lat, w.lon, String(w.type || "fix").toLowerCase())) nav.counts.fix++;
  for (const a of airports || [])
    nav.airports.set(String(a.name).toUpperCase(), { lat: a.lat, lon: a.lon });
  for (const r of runways || [])
    nav.runways.push({
      a: r.ident1,
      b: r.ident2,
      hdgA: r.hdg1,
      hdgB: r.hdg2,
      latA: r.lat1,
      lonA: r.lon1,
      latB: r.lat2,
      lonB: r.lon2,
      icao: r.airport,
    });
  for (const s of stars || []) {
    const e = {
      type: "STAR",
      icao: s.airport,
      rwy: s.runway,
      name: String(s.name).toUpperCase(),
      points: (s.waypoints || []).map((x: string) => String(x).toUpperCase()),
    };
    const list = nav.procs.get(e.name) || [];
    list.push(e);
    nav.procs.set(e.name, list);
  }
  return nav;
}
