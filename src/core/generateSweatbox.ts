// generateSweatbox.ts
//
// Ported from the rc3 shell (function generateSweatbox). This is the EuroScope
// .scn serializer — output parity is the top priority, so nothing here is
// reinterpreted. The one structural change is the waypoint lookup: a Map built
// once per call replaces a linear scan per route token, with first-occurrence
// semantics identical to Array.prototype.find (the parity suite holds the
// output to the byte). Preserves: AIRPORT_ALT formatting, ILS lines, the
// HOLDING:<fix>:<inbound>:<-1|1> directive, per-controller PSEUDOPILOT:ALL, the
// @N line with heading encoded as round(heading*2.88)*4 (fields 8 and 10 literal
// zeros), $FP / SIMDATA:...:0.010:0.0 / $ROUTE, optional START, DELAY:3:7,
// optional REQALT:<wpt>:<alt>, and optional INITIALPSEUDOPILOT.
//
// The speed block (7.15.0), each part only when asked for — without it the
// output is byte for byte what it was: the PERFAC / PERFLINE blocks of the
// types the scenario flies (opts.perf, after AIRPORT_ALT); the filed TAS of
// each flight plan (the aircraft's own `tas`, else the table's cruise TAS for
// its type at its cruise level, else 420); IASVARIATION:<0–20> in every
// aircraft block (opts.iasVariation); the aircraft type in ICAO form
// TYPE/WTC-EQUIPMENT/SURVEILLANCE (opts.icaoEquipment === true).

import { preEntryOffset, bearingBetween, destinationPoint } from "./geo";
import { nearestResolvableIdx, stripRouteSuffixes } from "./route";
import { aircraftField, filedTas, iasVariationOf, perfLinesFor } from "./perf";

export function generateSweatbox(s: any, waypoints: any[] = [], opts: any = {}) {
  const initPP = (opts.initPseudoPilot || "").trim();
  const perf = opts.perf || null;
  const iasVar = iasVariationOf(opts.iasVariation);
  const icaoEquipment = opts.icaoEquipment === true;
  const L = ["PSEUDOPILOT:ALL", "", `AIRPORT_ALT:${(+s.airportAlt).toFixed(1)}`, ""];
  // Performance of the types this scenario flies, so the file does not depend
  // on the table of the EuroScope that loads it.
  const perfLines = perfLinesFor(
    perf,
    (s.aircraft || []).map((a: any) => a.type),
  );
  if (perfLines.length) L.push(...perfLines, "");
  for (const ils of s.ils)
    L.push(
      `ILS${ils.name}:${(+ils.lat1).toFixed(7)}:${(+ils.lon1).toFixed(7)}:${(+ils.lat2).toFixed(7)}:${(+ils.lon2).toFixed(7)}`,
    );
  // HOLDING:<fix>:<inbound>:<-1|1>   (−1 = left, 1 = right)
  for (const h of s.holdings || [])
    if (h.fix) L.push(`HOLDING:${h.fix}:${+h.inboundCourse || 0}:${h.turn === "L" ? -1 : 1}`);
  L.push("");
  for (const c of s.controllers) {
    L.push("PSEUDOPILOT:ALL");
    L.push(`CONTROLLER:${c.callsign}:${c.freq}`);
  }
  // name -> waypoint, first occurrence wins — exactly what waypoints.find did.
  const wpByName = new Map<string, any>();
  for (const w of waypoints) if (!wpByName.has(w.name)) wpByName.set(w.name, w);
  for (const a of s.aircraft) {
    let sLat = +a.lat,
      sLon = +a.lon;
    let offsetApplied = false;
    if ((+a.preEntryNm || 0) > 0) {
      if (a.spawnBrg !== undefined && a.spawnBrg !== null) {
        // Anchored on a FIR-boundary crossing rather than a fix: lat/lon is the
        // crossing itself, so back off along the reciprocal of the crossed
        // leg's bearing. Same contract as the fix case — the aircraft ends up
        // outside, on its own inbound track, never sitting on the line.
        const off = destinationPoint(+a.lat, +a.lon, (+a.spawnBrg + 180) % 360, +a.preEntryNm);
        sLat = off.lat;
        sLon = off.lon;
        offsetApplied = true;
      } else if (a.spawnWaypoint && waypoints.length > 0) {
        // The STAR template is the third route tried for the inbound bearing
        // (7.11.0; rc3 never passed it). A real FPL ends at the STAR entry and
        // the sim route is trimmed to the spawn fix, so without it an arrival
        // spawned on an IAF fell back to the reverse of the NEXT leg and sat
        // off the STAR track. Goldens carry no such aircraft: byte-identical.
        const off = preEntryOffset(
          a.spawnWaypoint,
          a.simRoute,
          +a.preEntryNm,
          waypoints,
          a.fpRoute,
          a.starRoute,
        );
        if (off) {
          sLat = off.lat;
          sLon = off.lon;
          offsetApplied = true;
        }
      }
    }
    // Initial heading — encoded into @N's 9th field per EuroScope's
    // scenario file docs (https://www.euroscope.hu/wp/scenario-file/).
    // The documented format is:
    //   @<flag>:<cs>:<sqk>:1:<lat>:<lon>:<alt>:0:<encoded_heading>:0
    // Fields 8 and 10 are LITERAL ZEROS. Field 9 is heading encoded as:
    //   ((int)(heading * 2.88 + 0.5)) << 2     ≡   round(h * 2.88) * 4
    //
    // Previous code wrote `gs` into field 9 (treating it as groundspeed,
    // which @N has no field for) and computed heading into field 8
    // (which is a static 0). EuroScope was decoding the `gs` value as an
    // encoded heading: gs of 0–280 decodes to 0°–26°, which is exactly
    // the "every aircraft spawns pointing north" symptom we started from.
    //
    // Heading computation, in priority order:
    // - Primary (parity-locked): bearing from the (post-offset) spawn position
    //   to the immediate next route token — unchanged from rc3 so the golden
    //   fixtures (pure fix chains) serialize byte-identically.
    // - When the immediate token doesn't resolve (real filed routes interleave
    //   airway designators like UN858 that are never in navdata):
    //   1. If a pre-entry offset was applied, target the spawn waypoint itself —
    //      the aircraft sits on its inbound leg, so this IS the leg heading.
    //      (The old "walking can pick a misleading direction" argument no
    //      longer holds once the offset places the spawn on the correct leg.)
    //   2. Otherwise walk forward past airway tokens to the nearest
    //      resolvable fix.
    //   3. Departure fallback: runway heading × 10 (SIDs typically hold runway
    //      heading on the first leg).
    //   4. Bearing toward the spawn waypoint (covers auto-boundary last-resort
    //      radial spawns; degenerates to the old 0 when sitting on the fix).
    let hdg: number | null = null;
    let toks: string[] = [];
    const spawnWpt = (a.spawnWaypoint || "").toUpperCase();
    if (a.simRoute && waypoints.length > 0) {
      toks = String(a.simRoute)
        .trim()
        .split(/\s+/)
        .filter(Boolean)
        .map((t) => t.split("/")[0].toUpperCase());
      // Target the first resolvable fix AFTER the spawn fix wherever it sits in
      // the route — an aircraft whose sim route was not trimmed to its spawn
      // fix used to aim at token 0, i.e. back up its own track. Legacy aircraft
      // keep the rc3 rule (token 1 if it opens on the spawn fix, else token 0);
      // one golden fixture encodes exactly that.
      const spawnIdx = toks.indexOf(spawnWpt);
      const targetIdx =
        a.spawnMode !== undefined && spawnIdx >= 0 ? spawnIdx + 1 : toks[0] === spawnWpt ? 1 : 0;
      if (targetIdx < toks.length) {
        const target = wpByName.get(toks[targetIdx]);
        if (target) hdg = Math.round(bearingBetween(sLat, sLon, target.lat, target.lon));
      }
    }
    // The airway-aware fallbacks only run for aircraft that carry the
    // post-rc3 spawnMode marker (rules that went through the app's
    // create/import paths). Legacy aircraft — including one golden fixture
    // whose oracle output literally encodes the north-pointing bug — keep the
    // rc3 chain byte-for-byte: primary → runway → 0.
    const newSpawn = a.spawnMode !== undefined;
    const spawnWp = spawnWpt ? wpByName.get(spawnWpt) || null : null;
    if (hdg === null && newSpawn && offsetApplied && spawnWp) {
      hdg = Math.round(bearingBetween(sLat, sLon, spawnWp.lat, spawnWp.lon));
    }
    if (hdg === null && newSpawn && toks.length > 0) {
      const from = toks[0] === spawnWpt ? 1 : 0;
      const ni = nearestResolvableIdx(toks, from, 1, waypoints);
      if (ni >= 0) {
        const target = wpByName.get(toks[ni]);
        if (target) hdg = Math.round(bearingBetween(sLat, sLon, target.lat, target.lon));
      }
    }
    if (hdg === null && a.isDeparture && a.runway) {
      const m = String(a.runway).match(/^(\d{1,2})/);
      if (m) hdg = +m[1] * 10;
    }
    if (hdg === null && newSpawn && spawnWp) {
      hdg = Math.round(bearingBetween(sLat, sLon, spawnWp.lat, spawnWp.lon));
    }
    if (hdg === null) hdg = 0;
    const encodedHdg = Math.round(hdg * 2.88) * 4;
    L.push("", "PSEUDOPILOT:ALL");
    L.push(
      `@N:${a.callsign}:${a.squawk}:1:${sLat.toFixed(7)}:${sLon.toFixed(7)}:${a.alt}:0:${encodedHdg}:0`,
    );
    L.push(
      `$FP${a.callsign}:*A:I:${aircraftField(a.type, icaoEquipment)}:${filedTas(a, perf)}:${a.origin}:0000:0000:${a.cruiseAlt}:${a.dest}:00:00:0:0::/v/:${a.fpRoute}`,
    );
    L.push(`SIMDATA:${a.callsign}:*:*:25:1:0.010:0.0`);
    // EuroScope skips a route token carrying a speed/level suffix, so $ROUTE
    // is written with bare fixes ($FP above keeps the filed string verbatim).
    L.push(`$ROUTE:${newSpawn ? stripRouteSuffixes(a.simRoute) : a.simRoute}`);
    if (a.start !== "" && a.start != null && +a.start > 0) L.push(`START:${a.start}`);
    L.push("DELAY:3:7");
    if (a.reqAltWpt && a.reqAltVal) L.push(`REQALT:${a.reqAltWpt}:${a.reqAltVal}`);
    if (iasVar !== null) L.push(`IASVARIATION:${iasVar}`);
    if (initPP) L.push(`INITIALPSEUDOPILOT:${initPP}`);
  }
  L.push("");
  return L.join("\n");
}
