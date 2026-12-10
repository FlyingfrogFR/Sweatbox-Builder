// generateFromRule.ts
//
// Copied VERBATIM from the rc3 shell (function generateFromRule). The only
// changes are mechanical: Math.random() -> rng(), window.SB.stars -> getStars(),
// and explicit imports of the helpers the shell exposed on window.SB. The
// algorithm — squawk '0000'->rule fallback, routeContains filter, the
// excludeNonRouting acceptable-set built from STAR upstream fixes, the
// rate/separation interval math, count = floor(duration/intMin)+1 — is unchanged
// EXCEPT for one intentional bug-fix divergence from rc3: pool-sourced
// callsigns are now checked against / registered in usedSet (rc3 never did
// either, so two rules with overlapping pool filters emitted duplicate
// callsigns). The fix only changes output for inputs the golden fixtures
// avoid — no fixture runs two overlapping pool rules, and every fixture pool
// entry carries a unique callsign — so parity with the goldens is preserved;
// tests/dedup.test.ts exercises the divergence port-side only.

import { computeSpawnGs } from "./speed";
import { GS_BY_WTC } from "./tables";
import { trimRoute, pickPool, expandCS, nearestResolvableIdx, stripRouteSuffixes } from "./route";
import { preEntryOffset, bearingBetween, destinationPoint, distanceNm, insideFir } from "./geo";
import { climbAlt, pickClimbOut, flOf, MIN_ORIGIN_NM, MIN_CLIMB_ALT } from "./climb";
import { iasToTas } from "./speed";
import { genCS } from "./callsign";
import { assignSquawk } from "./squawk";
import { uid } from "./uid";
import { getStars } from "./stars";
import { rng } from "./rng";

// Home airport of the scenario: origin of departures / destination of
// arrivals. A rule created before the field existed carries no homeIcao and
// INHERITS the scenario's airport (scenarioHome, resolved by the app from the
// export plate: pinned ICAO, else the slot name / controllers). Only a caller
// that passes no scenarioHome at all — the golden harness, legacy callers —
// gets the original hardcoded LFPG, so legacy rulesets still generate
// byte-identically there while the app never silently substitutes Paris.
function homeApt(rule: any, scenarioHome?: string) {
  if (rule.homeIcao !== undefined) return String(rule.homeIcao).trim().toUpperCase();
  return scenarioHome === undefined ? "LFPG" : String(scenarioHome).trim().toUpperCase();
}

// Spawn schedule for a rule. Default ("regular", or field absent) keeps the
// original evenly-spaced times — and makes NO rng() calls, so legacy rules and
// the golden fixtures generate byte-identically. timingMode "random" keeps the
// SAME aircraft count but draws the spawn times randomly across the window,
// never closer than MIN_RANDOM_GAP_MIN from the same fix: sorted uniforms over
// the slack the gaps leave, floors re-added, then a cumulative pass so the
// 2-minute guarantee survives the 0.1-min start rounding.
const MIN_RANDOM_GAP_MIN = 2;
function buildSchedule(rule: any, count: number, intMin: number): number[] {
  const t0 = +rule.startOffset || 0;
  if (rule.timingMode !== "random") {
    const t = [];
    for (let i = 0; i < count; i++) t.push(t0 + i * intMin);
    return t;
  }
  const gap = MIN_RANDOM_GAP_MIN;
  const slack = Math.max(0, (+rule.duration || 0) - gap * (count - 1));
  const u: number[] = [];
  for (let i = 0; i < count; i++) u.push(rng() * slack);
  u.sort((a, b) => a - b);
  const t: number[] = [];
  for (let i = 0; i < count; i++) {
    let v = Math.round((t0 + u[i] + i * gap) * 10) / 10;
    if (i > 0 && v < t[i - 1] + gap) v = Math.round((t[i - 1] + gap) * 10) / 10;
    t.push(v);
  }
  return t;
}

// First intersection of the leg a->b with any boundary segment, as a fraction
// along the leg (so "earliest crossing" is well defined). Planar maths with
// longitude scaled by cos(lat): at FIR scale the error is far below the 1 NM
// spawn offset. Segments are [lat1, lon1, lat2, lon2].
function firstBoundaryHit(
  a: { lat: number; lon: number },
  b: { lat: number; lon: number },
  segs: number[][],
) {
  const k = Math.cos((((a.lat + b.lat) / 2) * Math.PI) / 180) || 1;
  const x1 = a.lon * k,
    y1 = a.lat,
    x2 = b.lon * k,
    y2 = b.lat;
  let best: { t: number; lat: number; lon: number } | null = null;
  for (const sg of segs) {
    const X1 = sg[1] * k,
      Y1 = sg[0],
      X2 = sg[3] * k,
      Y2 = sg[2];
    const d = (x2 - x1) * (Y2 - Y1) - (y2 - y1) * (X2 - X1);
    if (Math.abs(d) < 1e-12) continue; // parallel
    const t = ((X1 - x1) * (Y2 - Y1) - (Y1 - y1) * (X2 - X1)) / d;
    const u = ((X1 - x1) * (y2 - y1) - (Y1 - y1) * (x2 - x1)) / d;
    if (t < 0 || t > 1 || u < 0 || u > 1) continue;
    if (!best || t < best.t)
      best = { t, lat: a.lat + t * (b.lat - a.lat), lon: a.lon + t * (b.lon - a.lon) };
  }
  return best;
}

// FIR boundaries are level-dependent, so every boundary test is made at the
// level the aircraft will actually spawn at. ±2000 ft of slack absorbs
// sector-stack edges (an FL360 flight between a 295–345 sector and a 365–660
// one belongs to both for our purposes).
const BAND_SLACK = 2000;
const inBand = (ft: number, lower: number, upper: number) =>
  ft >= lower - BAND_SLACK && ft <= upper + BAND_SLACK;

/**
 * Continue an arrival's sim route onto the ESE STAR for the runway in use.
 *
 * ESE STAR lines are full expansions with transition-encoded names
 * ("STAR:LFBO:32L:NARAK8NxFUZAP:NARAK FUZAP BO608 … IO32L FF32L"), so joining
 * means finding where the filed route meets the STAR's own first fix and then
 * following the STAR from there. The filed route is NOT truncated before that
 * point — the aircraft flies its own route in and only the tail is replaced.
 *
 * Returns the new route, or null when nothing joins.
 */
function joinStar(simRoute: string, dest: string, rwy: string, stars: any[]) {
  const toks = String(simRoute || "")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((t) => t.split("/")[0].toUpperCase());
  if (!toks.length) return null;
  const cands = (stars || []).filter(
    (s: any) =>
      String(s.airport || "").toUpperCase() === String(dest || "").toUpperCase() &&
      String(s.runway || "").toUpperCase() === String(rwy || "").toUpperCase() &&
      (s.waypoints || []).length > 1,
  );
  if (!cands.length) return null;
  const firstFix = (s: any) => String(s.waypoints[0]).toUpperCase();
  // Scan BACKWARD: an early coincidental match (a fix that also opens a STAR
  // but is nowhere near the arrival) must not capture the join.
  for (let j = toks.length - 1; j >= 0; j--) {
    const here = cands.filter((s: any) => firstFix(s) === toks[j]);
    if (!here.length) continue;
    // Several transitions can share an initial fix — take the one that follows
    // the filed route furthest ("… NARAK FUZAP" picks NARAK8NxFUZAP).
    let best = here[0];
    let bestLen = 1;
    for (const s of here) {
      const w = (s.waypoints || []).map((x: string) => String(x).toUpperCase());
      let n = 0;
      while (n < w.length && j + n < toks.length && w[n] === toks[j + n]) n++;
      if (n > bestLen) {
        bestLen = n;
        best = s;
      }
    }
    const tail = (best.waypoints || []).slice(bestLen);
    const joined = [...toks.slice(0, j + bestLen), ...tail].join(" ");
    return joined === toks.join(" ") ? null : joined;
  }
  return null;
}

// Identity of a pool entry for claim-once generation. Pool entries minted by
// the app carry an id; synthetic ones (tests, hand-built pools) fall back to
// the flight's identity.
export const claimKey = (p: any) =>
  String(p?.id || [p?.callsign, p?.origin, p?.dest].join("|")).toUpperCase();

const OCTANTS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
const octantOf = (brg: number) => OCTANTS[Math.round((((brg % 360) + 360) % 360) / 45) % 8];

export function generateFromRule(
  rule: any,
  waypoints: any[],
  usedSet: Set<string> = new Set(),
  pool: any[] = [],
  copx?: any[],
  boundaryFir?: string,
  firBounds?: Record<string, number[][]>,
  starsIn?: any[],
  claimedSet?: Set<string>,
  scenarioHome?: string,
  // Airports of the loaded sector file ({name, lat, lon}; they are not in
  // `waypoints`). With them, "origin inside the FIR" is decided by geometry
  // and climbing entries know how far each flight has come. Absent → the
  // pre-v10 behaviour exactly.
  airports?: any[],
) {
  // autoBoundary (pool rules only): each aircraft spawns where ITS OWN filed
  // route crosses the scenario FIR boundary — no rule-level spawn waypoint.
  const autoBoundary = rule.spawnMode === "autoBoundary" && !!rule.poolSource;
  // A template rule that inherits its home airport needs the scenario to have
  // one. The app passes "" when it cannot tell — say so, rather than quietly
  // generating traffic for an airport nobody chose.
  if (!rule.poolSource && rule.homeIcao === undefined && scenarioHome === "")
    return {
      aircraft: [],
      error:
        "No home airport: set HOME ICAO on the rule, or give the scenario one (name it after the airport, or add a controller)",
    };
  // STARs come from the same mirror the excludeNonRouting filter already reads,
  // so no new plumbing is needed; tests can pass them explicitly.
  const starList = starsIn || getStars() || [];
  // The presence of the (post-rc3) spawnMode key arms the never-on-fix
  // invariant: min 1 NM pre-entry offset, and no silent on-fix placement when
  // no inbound bearing is derivable. Raw legacy rules without the key (the
  // golden fixtures) keep rc3 behavior byte-for-byte; every rule that passes
  // through the app's create/import paths carries the key via emptyRule().
  const hasNewFields = rule.spawnMode !== undefined;
  const effPre = hasNewFields ? Math.max(1, +rule.preEntryNm || 1) : +rule.preEntryNm || 0;
  const wp = autoBoundary ? null : waypoints.find((w) => w.name === rule.spawnWaypoint);
  if (!autoBoundary && !wp)
    return { aircraft: [], error: `Waypoint "${rule.spawnWaypoint}" not found in navdata` };
  const _rgs = (() => {
    if (rule.gsMode === "fixed") return computeSpawnGs(rule, "");
    const ft = (rule.typePool || "").split(",")[0].trim().toUpperCase();
    return computeSpawnGs(rule, ft) || GS_BY_WTC.M;
  })();
  const intMin =
    rule.schedulingMode === "separation"
      ? (rule.nmSeparation / Math.max(_rgs, 1)) * 60
      : 60 / Math.max(rule.rate, 0.1);
  const rwy = rule.rwyInUse || rule.runway || "";
  const fpTemplates = (rule.fpRouteTemplates || []).filter(Boolean);
  const pickFP = () =>
    fpTemplates.length > 0
      ? fpTemplates[Math.floor(rng() * fpTemplates.length)]
      : rule.fpRouteTemplate || "";

  if (rule.poolSource) {
    const dDep = (rule.poolDep || "").toUpperCase().trim();
    const dArr = (rule.poolArr || "").toUpperCase().trim();
    const dDepList = dDep
      .split(",")
      .map((s: string) => s.trim())
      .filter(Boolean);
    const dArrList = dArr
      .split(",")
      .map((s: string) => s.trim())
      .filter(Boolean);
    // routeContains — comma-separated waypoint tokens that MUST appear in
    // the pool aircraft's filed route for it to be eligible. Use this for
    // departures (where spawnWaypoint is a synthetic runway-end fix that
    // never appears in real FPs) or any rule where you want a directional
    // filter beyond DEP/ARR. E.g. routeContains: "BATAG,PO302" keeps only
    // LFPO departures heading southeast on the BATAG family.
    // autoBoundary ignores routeContains / excludeNonRouting — the boundary
    // crossing IS the routing filter. DEP/ARR filters still apply.
    const rcList = (autoBoundary ? "" : rule.routeContains || "")
      .toUpperCase()
      .trim()
      .split(",")
      .map((s: string) => s.trim())
      .filter(Boolean);
    let matches = pool.filter((p) => {
      // Claim-once: a flight plan belongs to whichever rule emits it first, so
      // an LFPO->LEBL plan taken by the LFPO departure rule cannot also be
      // emitted at cruise by an LEBL transit rule. Rules consume the pool in
      // list order. Absent the set (legacy callers, golden harness) nothing is
      // claimed and behaviour is exactly as before.
      if (claimedSet && claimedSet.has(claimKey(p))) return false;
      if (dDepList.length && !dDepList.includes(p.origin)) return false;
      if (dArrList.length && !dArrList.includes(p.dest)) return false;
      if (rcList.length) {
        const tokens = (p.route || "")
          .toUpperCase()
          .split(/\s+/)
          .map((t: string) => t.split("/")[0]);
        if (!rcList.some((tok: string) => tokens.includes(tok))) return false;
      }
      return true;
    });

    // ---- autoBoundary: derive each aircraft's entry into the session FIR
    // from its OWN filed route (a filter before the count loop — the rate math
    // below is untouched).
    //
    // Two sources, in order of preference:
    //   1. BOUNDARY GEOMETRY from the ESE's [AIRSPACE] sectorlines — the first
    //      place the route actually crosses the FIR edge. Works with any ESE
    //      and any AIRAC, and puts the aircraft exactly on the boundary
    //      instead of at the nearest published gate.
    //   2. FIR_COPX gates — the published crossing points, used when the file
    //      has no usable sector geometry.
    // spawnPlan[pool entry] = where and how that aircraft enters.
    // The level this aircraft will spawn at — its own filed cruise under
    // spawnAltMode "poolCruise", otherwise the rule's spawn altitude.
    const levelOf = (tmpl: any) =>
      rule.spawnAltMode === "poolCruise" ? (tmpl.cruiseFL || 350) * 100 : +rule.spawnAlt || 18000;

    let bandFallbackNote: string | null = null;
    let insideOriginNote: string | null = null;
    const bandFallbackSet = new Set<any>();
    const spawnPlan = new Map<
      any,
      {
        fixName: string;
        fixWp: any;
        at?: { lat: number; lon: number };
        brg?: number;
        fromName?: string;
        fromWp?: any;
      }
    >();
    let ref: { lat: number; lon: number } | null = null;
    // Climbing entries (v10): only for autoBoundary rules that spawn each
    // aircraft at its own filed cruise — a fixed spawn altitude is the
    // author's explicit choice and is left alone.
    const climbOn = rule.climbOuts === true && autoBoundary && rule.spawnAltMode === "poolCruise";
    let climbCtx: {
      fir: string;
      wpByName: Map<string, any>;
      aptByName: Map<string, any>;
    } | null = null;
    if (autoBoundary) {
      const fir = (boundaryFir || "").trim().toUpperCase();
      const wpByName = new Map(waypoints.map((w) => [String(w.name).toUpperCase(), w]));
      const segs = (firBounds || {})[fir] || [];
      const useGeometry = segs.length > 0;
      const aptByName = new Map<string, any>();
      for (const a of airports || []) {
        const n = String(a?.name || "")
          .trim()
          .toUpperCase();
        if (n && Number.isFinite(+a.lat) && Number.isFinite(+a.lon) && !aptByName.has(n))
          aptByName.set(n, a);
      }
      climbCtx = { fir, wpByName, aptByName };

      // Gates INTO the session FIR only (toFir filter): a route may cross a
      // neighbouring FIR first, and its first boundary fix overall would
      // spawn it a whole FIR too early.
      // fix -> the into-FIR entries published for it, each with the band of the
      // sector the traffic is arriving OUT of (the correct discriminator: it is
      // the airspace the aircraft is in when it reaches the fix).
      const gateEntries = new Map<string, { destApt: string; lower: number; upper: number }[]>();
      for (const c of copx || []) {
        if (c.kind !== "fir" || String(c.toFir || "").toUpperCase() !== fir) continue;
        const f = String(c.fix || "").toUpperCase();
        if (!wpByName.has(f)) continue;
        if (!gateEntries.has(f)) gateEntries.set(f, []);
        gateEntries.get(f)!.push({
          destApt: String(c.destApt || "").toUpperCase(),
          lower: +c.fromLower || 0,
          upper: c.fromUpper === undefined ? Infinity : +c.fromUpper,
        });
      }
      // Airports INSIDE the session FIR, derived from the gates themselves: an
      // into-FIR entry publishes the TFLs for a destination field, so every
      // non-"*" destApt on a toFir === fir line is one of this FIR's own
      // airports. An aircraft departing one of them starts inside the FIR and
      // has no entry gate by definition — geometry mode would otherwise find
      // its EXIT crossing and spawn a local departure mid-FIR at cruise.
      // Known limitation: a small field that never appears as a destApt on any
      // entry gate is not caught. The funnel line below makes such gaps
      // visible. Point-in-polygon against the sectorline soup is NOT an option
      // — internal sectorlines break ray-casting.
      const internalApts = new Set<string>();
      // Departure airports the ESE publishes a climb INTO this FIR for — by
      // definition outside it (fields beyond the FIR, or under its upper
      // sectors only).
      const climbOutDeps = new Set<string>();
      for (const c of copx || []) {
        if (c.kind !== "fir" || String(c.toFir || "").toUpperCase() !== fir) continue;
        const d = String(c.destApt || "")
          .trim()
          .toUpperCase();
        if (d && d !== "*") internalApts.add(d);
        const dep = String(c.depApt || "")
          .trim()
          .toUpperCase();
        if (dep) climbOutDeps.add(dep);
      }
      // v10: with the sector file's airports and sector-tagged boundary
      // segments (an ESE parsed by v10+), the FIR's own fields are decided by
      // geometry — the destApt heuristic above both over- and under-reports
      // (LEBL/LFLL in, LFBZ/LFBH out). Without them, the heuristic stands.
      const geomInside = aptByName.size > 0 && segs.some((sg: number[]) => sg.length > 6);
      const insideMemo = new Map<string, boolean>();
      const originInside = (orig: string) => {
        if (!geomInside) return internalApts.has(orig);
        if (insideMemo.has(orig)) return insideMemo.get(orig)!;
        let v: boolean;
        if (climbOutDeps.has(orig)) v = false;
        else {
          const a = aptByName.get(orig);
          v = a ? insideFir({ lat: +a.lat, lon: +a.lon }, segs) : internalApts.has(orig);
        }
        insideMemo.set(orig, v);
        return v;
      };
      if (!fir || (!useGeometry && gateEntries.size === 0))
        return {
          aircraft: [],
          error: !fir
            ? "Auto-boundary spawn: set the scenario FIR in the C1 tab"
            : `Auto-boundary spawn: the loaded ESE has no ${fir} sector geometry and no ${fir} FIR_COPX gates`,
        };

      // Direction reference: centroid of the boundary, or of the gates.
      if (useGeometry) {
        let sLat = 0,
          sLon = 0;
        for (const sg of segs) {
          sLat += sg[0] + sg[2];
          sLon += sg[1] + sg[3];
        }
        ref = { lat: sLat / (segs.length * 2), lon: sLon / (segs.length * 2) };
      } else {
        let sLat = 0,
          sLon = 0;
        for (const f of gateEntries.keys()) {
          const w = wpByName.get(f)!;
          sLat += w.lat;
          sLon += w.lon;
        }
        ref = { lat: sLat / gateEntries.size, lon: sLon / gateEntries.size };
      }

      const dirList = (rule.entryDirection || "")
        .toUpperCase()
        .split(",")
        .map((s: string) => s.trim())
        .filter(Boolean);
      const nDepArr = matches.length;
      let nBoundary = 0;
      let nBandFallback = 0;
      let nInsideOrigin = 0;
      const insideOrigins = new Set<string>();
      const survivors: any[] = [];
      for (const p of matches) {
        // Origin inside the FIR — no entry to derive. Excluded here rather
        // than downstream so it never reaches the boundary scan.
        const orig = String(p.origin || "")
          .trim()
          .toUpperCase();
        if (orig && originInside(orig)) {
          nInsideOrigin++;
          insideOrigins.add(orig);
          continue;
        }
        const toks = (p.route || "")
          .toUpperCase()
          .split(/\s+/)
          .filter(Boolean)
          .map((t: string) => t.split("/")[0]);
        let plan: {
          fixName: string;
          fixWp: any;
          at?: { lat: number; lon: number };
          brg?: number;
          fromName?: string;
          fromWp?: any;
        } | null = null;

        const level = levelOf(p);
        let banded = true;

        if (useGeometry) {
          // Only the boundary that exists at THIS aircraft's level: most
          // sectorlines are low-level TMA/CTR edges deep inside the FIR, and a
          // UAC-level flight must not "enter" the FIR across one of those.
          const atLevel = segs.filter((sg) => sg.length < 6 || inBand(level, sg[4], sg[5]));
          const legs = toks.map((t: string) => wpByName.get(t)).filter(Boolean) as any[];
          const names = toks.filter((t: string) => wpByName.has(t));
          const scan = (use: number[][]) => {
            for (let i = 0; i < legs.length - 1; i++) {
              const hit = firstBoundaryHit(legs[i], legs[i + 1], use);
              if (!hit) continue;
              return {
                fixName: names[i + 1],
                fixWp: legs[i + 1],
                at: { lat: hit.lat, lon: hit.lon },
                brg: bearingBetween(legs[i].lat, legs[i].lon, legs[i + 1].lat, legs[i + 1].lon),
                // the last filed fix strictly BEFORE the crossing — the
                // priorFix anchor, and the distance the gate measures from
                fromName: names[i],
                fromWp: legs[i],
              };
            }
            return null;
          };
          plan = scan(atLevel);
          // Rather than drop the aircraft, fall back to the level-blind
          // boundary and say so — a band that excludes everything usually means
          // unusual sector altitudes in the file, not that the flight stays out.
          if (!plan) {
            plan = scan(segs);
            if (plan) banded = false;
          }
        }
        if (!plan && gateEntries.size) {
          // Published gates: a route token counts as this aircraft's entry only
          // when one of its into-FIR entries is published for the band the
          // aircraft is in. The FROM sector's band is the discriminator — that
          // is the airspace the aircraft occupies on the way in. Without it an
          // FL360 flight on "DEKOD UN857 DISAK" gates at DEKOD (published
          // FL195-265) and spawns well inside the upper-level boundary.
          const dest = String(p.dest || "").toUpperCase();
          const pick = (bandAware: boolean) => {
            const fits = (e: { lower: number; upper: number }) =>
              !bandAware || inBand(level, e.lower, e.upper);
            const cands = toks.filter((t: string) => (gateEntries.get(t) || []).some(fits));
            if (!cands.length) return null;
            const fixName =
              cands.find((f: string) =>
                (gateEntries.get(f) || []).some((e) => e.destApt === dest && fits(e)),
              ) || cands[0];
            return { fixName, fixWp: wpByName.get(fixName)! };
          };
          plan = pick(true);
          if (!plan) {
            plan = pick(false);
            if (plan) banded = false;
          }
        }
        if (!plan) continue;
        nBoundary++;
        if (!banded) {
          nBandFallback++;
          bandFallbackSet.add(p);
        }
        const at = plan.at || plan.fixWp;
        if (
          dirList.length &&
          !dirList.includes(octantOf(bearingBetween(ref.lat, ref.lon, at.lat, at.lon)))
        )
          continue;
        spawnPlan.set(p, plan);
        survivors.push(p);
      }
      if (!survivors.length)
        return {
          aircraft: [],
          error: `Auto-boundary (${useGeometry ? `${fir} boundary geometry` : `${fir} published gates`}): ${nDepArr} matched DEP/ARR${nInsideOrigin ? ` · ${nInsideOrigin} origin inside FIR` : ""} · ${nBoundary} enter the FIR${nBandFallback ? ` (${nBandFallback} via band fallback)` : ""} · 0 match direction [${dirList.join(",") || "any"}]`,
        };
      matches = survivors;
      // Excluded aircraft leave no generated record to tag, so the funnel line
      // and this warning are where the exclusion is visible — with the fields
      // named, so an unexpected one is obvious at a glance.
      if (nInsideOrigin)
        insideOriginNote = `${nInsideOrigin} aircraft skipped — origin inside FIR (${[...insideOrigins].sort().join(", ")})`;
      if (nBandFallback)
        bandFallbackNote = `${nBandFallback} aircraft matched no ${fir} ${useGeometry ? "boundary" : "gate"} at their level — placed using the level-blind ${useGeometry ? "boundary" : "gate list"} instead`;
    }

    if (!autoBoundary && rule.excludeNonRouting !== false && rule.spawnWaypoint) {
      const spwn = rule.spawnWaypoint.toUpperCase();
      const rwy = (rule.rwyInUse || rule.runway || "").toUpperCase();
      const acceptable = new Set([spwn]);
      // Seed acceptable with routeContains tokens so the excludeNonRouting
      // check below doesn't reject aircraft that already passed the
      // routeContains filter (especially relevant for departures where the
      // synthetic spawnWaypoint won't be in any FP).
      for (const tok of rcList) acceptable.add(tok);
      for (const s of getStars() || []) {
        if ((s.iaf || "").toUpperCase() !== spwn) continue;
        if (rwy && (s.runway || "").toUpperCase() !== rwy) continue;
        const wpts = (s.waypoints || []).map((w: string) => w.toUpperCase());
        const iafIdx = wpts.indexOf(spwn);
        if (iafIdx < 0) continue;
        for (let i = 0; i < iafIdx; i++) acceptable.add(wpts[i]);
      }
      const before = matches.length;
      matches = matches.filter((p) =>
        (p.route || "")
          .toUpperCase()
          .split(/\s+/)
          .some((t: string) => acceptable.has(t.split("/")[0])),
      );
      if (!matches.length) {
        const upstreams = [...acceptable].filter((w) => w !== spwn);
        const hint = upstreams.length
          ? ` (or its STAR entry fix${upstreams.length > 1 ? "es" : ""}: ${upstreams.join(", ")})`
          : "";
        return {
          aircraft: [],
          error: `No pool aircraft route via "${rule.spawnWaypoint}"${hint}. ${before} matched DEP/ARR. Disable "Exclude non-routing" to override.`,
        };
      }
    }
    if (!matches.length)
      return {
        aircraft: [],
        error: `No pool aircraft match DEP="${dDep || "any"}" ARR="${dArr || "any"}"`,
      };
    const count = Math.max(1, Math.floor(rule.duration / intMin) + 1);
    const schedule = buildSchedule(rule, count, intMin);
    const anchorPrior = rule.spawnAnchor === "priorFix";
    const priorMax = +rule.priorFixMaxNm || 80;
    let excluded = 0;
    let noStar = 0;
    let noJoin = 0;
    let nClimbing = 0;
    const climbOrigins = new Set<string>();
    // joinFiledRoute: the sim route = the shared template (the SID), then the
    // aircraft's own filed route from its exit fix onward — so a departure
    // keeps flying after the last SID point instead of stopping there. Tail
    // tokens must resolve in navdata (airways and unknown names are dropped),
    // so the lookup set is built once per rule.
    // Departures only (a STAR template ends at the runway — nothing to join),
    // mirroring appendStar's arrival-only gate. Names are kept exactly as
    // navdata stores them: the same `w.name === token` equality the offset
    // math and the unresolved counter use.
    const joinFiled =
      rule.joinFiledRoute === true &&
      !!rule.isDeparture &&
      !!rule.simRouteTemplate &&
      !autoBoundary;
    const wptNames = joinFiled ? new Set(waypoints.map((w: any) => String(w.name))) : null;
    const out = [];
    for (let i = 0; i < Math.min(count, matches.length); i++) {
      const tmpl = matches[i];
      const startMin = schedule[i];
      const fpR = tmpl.route || pickFP();
      const typ = tmpl.type || pickPool(rule.typePool, i);

      // ---- per-aircraft spawn resolution (post-rc3; legacy rules without
      // spawnMode take the `wp`/rule-level path exactly as before).
      // Entry fix: the rule's waypoint, or this aircraft's own boundary gate.
      let spawnName: string = rule.spawnWaypoint;
      let spawnWp: any = wp;
      // Geometric entry: the exact point the route crosses the FIR edge, with
      // the leg's inbound bearing. Set only when boundary geometry produced it.
      let crossAt: { lat: number; lon: number } | null = null;
      let crossBrg: number | null = null;
      let crossFrom: string | null = null; // last filed fix before the crossing
      let spawnLabel: string | null = null;
      // How this aircraft's placement was arrived at — attached to the aircraft
      // so a field report ("it spawned in the wrong place") is diagnosable from
      // the saved scenario alone. Not serialized into the .scn.
      const how: string[] = [];
      // Route tokens that look like fixes but are not in the loaded navdata —
      // a high count usually means the wrong .sct, and it explains why a spawn
      // landed further along the route than expected.
      const unresolved = (fpR ? String(fpR).toUpperCase().split(/\s+/).filter(Boolean) : []).filter(
        (t: string) => {
          const b = t.split("/")[0];
          if (b === "DCT" || /^[A-Z]{1,3}\d{1,4}[A-Z]?$/.test(b)) return false; // DCT / airways
          if (!/^[A-Z]{2,6}$/.test(b)) return false;
          return !waypoints.some((w) => String(w.name).toUpperCase() === b);
        },
      ).length;
      if (autoBoundary) {
        const plan = spawnPlan.get(tmpl)!;
        spawnName = plan.fixName;
        spawnWp = plan.fixWp;
        how.push(plan.at ? "boundary-crossing" : "published-gate");
        if (bandFallbackSet.has(tmpl)) how.push("band-fallback");
        if (plan.at && plan.brg !== undefined) {
          crossAt = plan.at;
          crossBrg = plan.brg;
          crossFrom = plan.fromName || null;
          // The aircraft enters between two filed fixes, so neither of them
          // names the spawn: say where the boundary was crossed instead.
          spawnLabel = `${(boundaryFir || "").trim().toUpperCase()} boundary · ${plan.fromName || "?"}→${plan.fixName}`;
        }
      }
      // ---- climbing entries (v10) ----
      // A flight that left an airport close to the FIR cannot be at cruise
      // where it pops. With a published climb-out (the ESE's transfer level
      // for its departure airport and gate) it pops at that gate; either way
      // it pops no closer than MIN_ORIGIN_NM to its airport, at the altitude
      // a climb gives there, cleared up to the transfer level (or cruise).
      // When none of that lowers it, the aircraft is placed exactly as before.
      const cruiseFt = (tmpl.cruiseFL || 350) * 100;
      let climb: {
        acPre: number;
        alt: number;
        cleared: number;
        loaFix: string;
        loaLevel: number | null;
      } | null = null;
      let climbO: any = null;
      let climbLoa: any = null;
      if (climbOn && climbCtx) {
        const plan = spawnPlan.get(tmpl)!;
        climbO =
          climbCtx.aptByName.get(
            String(tmpl.origin || "")
              .trim()
              .toUpperCase(),
          ) || null;
        const ftoks = String(fpR || "")
          .toUpperCase()
          .split(/\s+/)
          .filter(Boolean)
          .map((t: string) => t.split("/")[0]);
        climbLoa = pickClimbOut(
          copx,
          climbCtx.fir,
          tmpl.origin,
          tmpl.dest,
          ftoks,
          climbCtx.wpByName,
          plan.fixName,
        );
      }
      // Back-off: never let the pop come closer than MIN_ORIGIN_NM to the
      // airport. By the triangle inequality, |O–anchor| − back-off ≥ 15 NM.
      // Rounded DOWN to 0.1 NM (a shorter back-off only moves the pop away
      // from the airport), so preEntryNm and the drawer read cleanly.
      const backOff = (anchor: { lat: number; lon: number }) =>
        climbO
          ? Math.min(
              effPre,
              Math.max(
                1,
                Math.floor(
                  (distanceNm(+climbO.lat, +climbO.lon, anchor.lat, anchor.lon) - MIN_ORIGIN_NM) *
                    10 +
                    1e-6, // absorbs float noise in the distance (1e-7 NM)
                ) / 10,
              ),
            )
          : effPre;
      // Levels for a pop: cleared to the published level (never above cruise),
      // and as high as a climb from the airport gets there.
      const levelsAt = (pop: { lat: number; lon: number }, loaLevel: number | null) => {
        const cleared = loaLevel !== null ? Math.min(loaLevel, cruiseFt) : cruiseFt;
        const reachable = climbO
          ? climbAlt(distanceNm(+climbO.lat, +climbO.lon, pop.lat, pop.lon))
          : cleared; // no coordinates: assume it made the transfer level
        const alt = Math.max(MIN_CLIMB_ALT, Math.min(cleared, Math.round(reachable / 1000) * 1000));
        // Judged on the level it would be placed at: a pop that rounds up to
        // cruise is level at cruise, i.e. not climbing (alt ≤ cleared, so this
        // also covers cleared < cruise).
        const climbing = alt < cruiseFt;
        return { cleared, climbing, alt };
      };
      if (climbLoa && climbCtx) {
        // With a published climb-out the anchor is its gate: that is where the
        // flow is actually handed over (the geometric crossing was computed at
        // cruise level, which this flight is not at).
        const gw = climbCtx.wpByName.get(String(climbLoa.fix).toUpperCase());
        const pre = backOff(gw);
        const pop = preEntryOffset(gw.name, trimRoute(fpR, gw.name), pre, waypoints, fpR);
        if (pop) {
          const lv = levelsAt(pop, +climbLoa.climbLevel);
          if (lv.climbing) {
            spawnName = gw.name;
            spawnWp = gw;
            crossAt = null;
            crossBrg = null;
            crossFrom = null;
            spawnLabel = gw.name;
            const hc = how.indexOf("boundary-crossing");
            if (hc >= 0) how[hc] = "published-gate";
            climb = {
              acPre: pre,
              alt: lv.alt,
              cleared: lv.cleared,
              loaFix: gw.name,
              loaLevel: +climbLoa.climbLevel,
            };
          }
        }
      }

      // spawnAnchor "priorFix": walk back from the entry fix in the aircraft's
      // own filed route to the previous resolvable fix, so the real filed leg
      // into the boundary gets flown. Falls back to the entry fix when there
      // is none, it's not in this FP, or it's farther than priorFixMaxNm.
      // A climb-out anchored on its published gate skips the walk.
      const entryName = spawnName;
      const entryWp = spawnWp;
      if (climb) {
        // anchored on the published gate — no prior-fix walk
      } else if (hasNewFields && anchorPrior && crossAt && crossFrom) {
        // Geometry mode: the candidate is the last filed fix strictly before
        // the crossing, and the gate measures candidate -> crossing — that is
        // the extra distance actually flown, not the whole fix-to-fix leg
        // (ARNAV->LMG is 83 NM, but ARNAV sits only 8 NM from the boundary).
        const plan = spawnPlan.get(tmpl)!;
        const cw = plan.fromWp;
        if (cw && distanceNm(cw.lat, cw.lon, crossAt.lat, crossAt.lon) <= priorMax) {
          spawnName = crossFrom;
          spawnWp = cw;
          spawnLabel = crossFrom;
          how.push("prior-fix");
          // The anchor is a real fix again: place it there and let the normal
          // upstream offset run from its own inbound leg.
          crossAt = null;
          crossBrg = null;
        }
      } else if (hasNewFields && anchorPrior && fpR) {
        const toks = String(fpR)
          .toUpperCase()
          .split(/\s+/)
          .filter(Boolean)
          .map((t: string) => t.split("/")[0]);
        const idxE = toks.indexOf(String(entryName).toUpperCase());
        if (idxE > 0) {
          const pi = nearestResolvableIdx(toks, idxE - 1, -1, waypoints);
          if (pi >= 0) {
            const pw = waypoints.find((w) => w.name === toks[pi]);
            if (pw && entryWp && distanceNm(pw.lat, pw.lon, entryWp.lat, entryWp.lon) <= priorMax) {
              spawnName = toks[pi];
              spawnWp = pw;
              how.push("prior-fix");
            }
          }
        }
      }
      const priorChosen = spawnName !== entryName;
      // autoBoundary: SIM RTE = the aircraft's own FP RTE from the spawn fix —
      // per-rule sim-route templates don't exist in this mode.
      let simR =
        autoBoundary || priorChosen
          ? trimRoute(fpR, spawnName)
          : trimRoute(rule.simRouteTemplate || fpR, spawnName);
      // joinFiledRoute (opt-in, pool departure rules with a sim template):
      // head = the template trimmed from the spawn fix (what simR already is),
      // tail = the filed route from its join point. The join is the first fix
      // OF THE PLAN that routeContains names (the SID exit), else the last
      // template fix that also appears in the plan. The head is cut at the join
      // fix wherever it sits in the template — the SID points after an exit
      // belong to other exits — so the route never doubles back. No join →
      // head only, counted. Done here so the never-on-fix check below sees the
      // route export will see.
      if (joinFiled && wptNames && !priorChosen) {
        const rawHead = String(simR).trim().split(/\s+/).filter(Boolean);
        const headToks = rawHead.map((t: string) => t.split("/")[0].toUpperCase());
        const filed = String(fpR || "")
          .trim()
          .split(/\s+/)
          .filter(Boolean)
          .map((t: string) => t.split("/")[0].toUpperCase());
        let j = filed.findIndex((t: string) => rcList.includes(t));
        if (j < 0)
          for (let h = headToks.length - 1; h >= 0 && j < 0; h--) j = filed.indexOf(headToks[h]);
        if (j < 0) {
          noJoin++;
          how.push("no-join");
        } else {
          const dest = String(tmpl.dest || "").toUpperCase();
          const tail = filed
            .slice(j)
            .filter((t: string) => t !== "DCT" && t !== dest && wptNames.has(t));
          let head = rawHead;
          if (tail.length) {
            const k = headToks.indexOf(tail[0]);
            if (k >= 0) head = rawHead.slice(0, k);
          }
          simR = [...head, ...tail].join(" ");
          how.push(`join-filed@${filed[j]}`);
        }
      }
      // Climbing without a published climb-out — or with one whose gate pop is
      // already at cruise (its level is not below cruise): anchor where the
      // existing logic put it (the crossing, or the entry / prior fix, which
      // can sit well upstream of the gate) and see whether a climb from the
      // airport gets the flight to cruise by the pop. Cleared = cruise.
      if (climbOn && !climb && spawnWp) {
        const crossing = !!(crossAt && crossBrg !== null && !priorChosen);
        const anchor = crossing ? crossAt! : spawnWp;
        const pre = backOff(anchor);
        const pop = crossing
          ? destinationPoint(crossAt!.lat, crossAt!.lon, (crossBrg! + 180) % 360, pre)
          : preEntryOffset(spawnName, simR, pre, waypoints, fpR, "");
        if (pop) {
          const lv = levelsAt(pop, null);
          if (lv.climbing)
            climb = { acPre: pre, alt: lv.alt, cleared: lv.cleared, loaFix: "", loaLevel: null };
        }
      }
      let acLat = spawnWp ? spawnWp.lat : 0;
      let acLon = spawnWp ? spawnWp.lon : 0;
      let acPre = hasNewFields ? effPre : +rule.preEntryNm || 0;
      // Bearing of the crossed leg, when the anchor is a boundary crossing
      // rather than a named fix — the serializer offsets along its reciprocal.
      let crossLegBrg: number | null = null;
      if (crossAt && crossBrg !== null && !priorChosen) {
        // The aircraft enters between two fixes, so the anchor is the crossing
        // point itself: store it with the leg bearing and let the serializer
        // back it off by preEntryNm along that leg, exactly as it does for a
        // fix-anchored spawn. Keeping preEntryNm (never 0 — the 1 NM invariant
        // applies here too) means an aircraft is never left sitting on the
        // boundary line, and the editor's slider still moves it.
        acLat = crossAt.lat;
        acLon = crossAt.lon;
        acPre = effPre;
        crossLegBrg = crossBrg;
        how.push("offset-at-crossing");
      } else if (hasNewFields) {
        // Never-on-fix invariant: predict the serializer's offset. When no
        // inbound bearing is derivable even after the airway walks:
        // autoBoundary uses the last-resort radial (spawn effPre NM beyond the
        // gate on the centroid→gate radial, i.e. outside the FIR, heading
        // toward the gate); waypoint mode excludes the aircraft and reports it.
        // Same inputs as the serializer (sim, FP, then the STAR template), so
        // the aircraft kept here are exactly the ones export can place.
        const off = preEntryOffset(
          spawnName,
          simR,
          acPre,
          waypoints,
          fpR,
          autoBoundary ? "" : rule.simRouteTemplate || "",
        );
        if (off) how.push("offset-upstream");
        if (!off && autoBoundary && ref && entryWp) {
          const radial = bearingBetween(ref.lat, ref.lon, entryWp.lat, entryWp.lon);
          const pos = destinationPoint(entryWp.lat, entryWp.lon, radial, effPre);
          spawnName = entryName;
          spawnWp = entryWp;
          simR = trimRoute(fpR, entryName);
          acLat = pos.lat;
          acLon = pos.lon;
          acPre = 0; // position is already offset — the serializer must not re-offset
          how.push("last-resort-radial");
        } else if (!off) {
          excluded++;
          continue;
        }
      }
      // A climbing entry keeps its backed-off distance (the placement block
      // above uses the rule's preEntryNm for the crossing case).
      if (climb && acPre !== 0) acPre = climb.acPre;

      // Continue onto the ESE STAR for the runway in use — the filed route is
      // kept up to where it meets the STAR, and the STAR takes over from there
      // (S3-style arrivals without truncating the enroute portion).
      // The sim route is what EuroScope flies: speed/level suffixes on a filed
      // token ("ETAMO/N0453F370") make it skip the fix, so SIM RTE carries bare
      // fixes. The filed $FP route keeps the original string.
      if (hasNewFields) simR = stripRouteSuffixes(simR);

      if (rule.appendStar && rule.rwyInUse && !rule.isDeparture) {
        const joined = joinStar(simR, tmpl.dest, rule.rwyInUse, starList);
        if (joined) simR = joined;
        else noStar++;
      }

      // spawnAltMode "poolCruise": each aircraft spawns at its own filed
      // cruise level (FP/level coherence for overflight bands). Absent or
      // "fixed" reproduces the original rule-level spawnAlt exactly. Note the
      // separation-mode interval math above keeps using the rule-level
      // representative speed (_rgs) — an acceptable approximation.
      let acAlt =
        rule.spawnAltMode === "poolCruise" ? (tmpl.cruiseFL || 350) * 100 : +rule.spawnAlt || 18000;
      let reqAltWpt = rule.reqAltWpt;
      let reqAltVal = rule.reqAltVal;
      let climbGs: number | null = null;
      if (climb) {
        acAlt = climb.alt;
        // Climbing below the level it is cleared to: say where it must be by
        // — the same REQALT:<fix>:<level> form departure rules export. A rule
        // that sets its own REQALT keeps it.
        // On the gate for a published climb-out; otherwise on the first fix
        // inside (the spawn may be a prior fix outside, only the back-off
        // distance downstream of the pop).
        if (acAlt < climb.cleared && !(rule.reqAltWpt && rule.reqAltVal)) {
          reqAltWpt = climb.loaFix || entryName;
          reqAltVal = String(climb.cleared);
        }
        // Display speed at a climb IAS (Mach 0.78 at FL090 would show ~500 kt).
        climbGs = Math.round(iasToTas(acAlt < 10000 ? 250 : 290, acAlt));
        how.push(
          climb.loaLevel !== null
            ? `climb-out · LoA ${flOf(climb.loaLevel)} @${climb.loaFix}${
                climb.cleared !== climb.loaLevel ? ` → ${flOf(climb.cleared)}` : ""
              }`
            : climbLoa
              ? `climb-out · LoA ${flOf(+climbLoa.climbLevel)} @${climbLoa.fix} not used → cruise`
              : "climb-out · no published level → cruise",
        );
        nClimbing++;
        climbOrigins.add(String(tmpl.origin || "").toUpperCase());
      }
      let cs = tmpl.callsign;
      if (!cs) {
        cs = genCS((rule.isDeparture ? dArr : dDep) || "", usedSet, { heavy: !!rule.heavy });
      } else if (usedSet.has(cs)) {
        // Overlapping pool rules select the same entries — suffix A-Z so the
        // .scn never carries two aircraft with the same callsign; numeric
        // suffixes past Z keep the guarantee airtight for pathological pools.
        const base = cs;
        let s = 0;
        while (usedSet.has(cs) && s < 26) {
          cs = base + String.fromCharCode(65 + s);
          s++;
        }
        for (let n = 2; usedSet.has(cs); n++) cs = base + n;
      }
      usedSet.add(cs);
      if (claimedSet) claimedSet.add(claimKey(tmpl));
      out.push({
        id: uid(),
        callsign: cs,
        squawk:
          rule.squawkMode === "random"
            ? assignSquawk(rule, typ)
            : tmpl.squawk && tmpl.squawk !== "0000"
              ? tmpl.squawk
              : rule.squawk || "1000",
        type: typ,
        origin: tmpl.origin,
        dest: tmpl.dest,
        cruiseAlt: (tmpl.cruiseFL || 350) * 100,
        lat: acLat,
        lon: acLon,
        alt: acAlt,
        gs: climbGs ?? computeSpawnGs(rule, typ, acAlt),
        runway: rwy,
        spawnWaypoint: spawnName,
        preEntryNm: acPre,
        fpRoute: fpR,
        simRoute: simR,
        starRoute: autoBoundary ? "" : rule.simRouteTemplate || "",
        start: Math.round(startMin * 10) / 10,
        reqAltWpt,
        reqAltVal,
        isDeparture: rule.isDeparture,
        ruleId: rule.id,
        // Marks aircraft whose spawn went through the never-on-fix invariant;
        // the serializer's airway-aware heading fallbacks key off this.
        ...(hasNewFields
          ? {
              spawnMode: autoBoundary ? "autoBoundary" : "waypoint",
              // What to show a human: a crossing is between two fixes, so the
              // functional spawnWaypoint alone would name the wrong thing.
              ...(spawnLabel ? { spawnLabel } : {}),
              ...(crossLegBrg !== null ? { spawnBrg: crossLegBrg } : {}),
              spawnDebug: `${spawnLabel || spawnName} · ${how.join(" · ") || "on-fix"} · ${acPre} NM${
                unresolved
                  ? ` · ${unresolved} route fix${unresolved > 1 ? "es" : ""} unresolved`
                  : ""
              }`,
            }
          : {}),
      });
    }
    return {
      aircraft: out,
      error: null,
      warning:
        [
          insideOriginNote,
          nClimbing > 0
            ? `${nClimbing} climbing in from nearby fields (${[...climbOrigins].sort().join(", ")})`
            : null,
          bandFallbackNote,
          noStar > 0
            ? `${noStar} aircraft kept their filed route — no ${rule.rwyInUse} STAR into their destination joins it`
            : null,
          noJoin > 0
            ? `${noJoin} aircraft: no join point — sim route ends at the template (their filed route names neither a ROUTE MUST CONTAIN fix nor a template fix)`
            : null,
        ]
          .filter(Boolean)
          .join(" · ") ||
        (excluded > 0
          ? `${excluded} aircraft skipped — no resolvable fix to derive the inbound leg (they would spawn exactly on ${rule.spawnWaypoint})`
          : null),
    };
  }

  const count = Math.max(1, Math.floor(rule.duration / intMin) + 1);
  const schedule = buildSchedule(rule, count, intMin);
  const useRand = rule.randomCallsign !== false;
  const regICAO = rule.isDeparture
    ? (rule.destPool || "").split(",")[0].trim()
    : (rule.originPool || "").split(",")[0].trim();
  let excludedTmpl = 0;
  const out = [];
  for (let i = 0; i < count; i++) {
    const startMin = schedule[i];
    const seq = (rule.seq || 1) + i;
    let cs;
    if (useRand) {
      cs = genCS(regICAO, usedSet, { heavy: !!rule.heavy });
    } else {
      cs = expandCS(rule.callsignPattern, seq);
      let b = 0;
      while (usedSet.has(cs) && b < 100) {
        b++;
        cs = expandCS(rule.callsignPattern, seq + b * 1000);
      }
      usedSet.add(cs);
    }
    const type = pickPool(rule.typePool, i);
    const fpR = pickFP();
    const simR = rule.simRouteTemplate
      ? trimRoute(rule.simRouteTemplate, rule.spawnWaypoint)
      : trimRoute(fpR, rule.spawnWaypoint);
    // Never-on-fix invariant (rules carrying the post-rc3 spawnMode key only —
    // raw legacy rules keep rc3 behavior byte-for-byte): when no inbound
    // bearing is derivable the aircraft would sit exactly on the fix, so it is
    // excluded and reported instead. Checked after the callsign draw so the
    // rng stream of the shared path is untouched.
    if (
      hasNewFields &&
      !preEntryOffset(rule.spawnWaypoint, simR, effPre, waypoints, fpR, rule.simRouteTemplate || "")
    ) {
      excludedTmpl++;
      continue;
    }
    out.push({
      id: uid(),
      callsign: cs,
      squawk: assignSquawk(rule, type),
      type,
      // Blank homeIcao (an explicit "" — a rule without the field inherits the
      // scenario's airport instead) means overflight/transit: BOTH ends come
      // from the pools. Golden-safe: no fixture rule carries a homeIcao key
      // and the harness passes no scenarioHome, so those still resolve to LFPG.
      origin: rule.isDeparture
        ? homeApt(rule, scenarioHome) || pickPool(rule.originPool, i)
        : pickPool(rule.originPool, i),
      dest: rule.isDeparture
        ? pickPool(rule.destPool, i)
        : homeApt(rule, scenarioHome) || pickPool(rule.destPool, i),
      cruiseAlt: +rule.cruiseAlt || 35000,
      lat: wp.lat,
      lon: wp.lon,
      alt: +rule.spawnAlt || 18000,
      gs: computeSpawnGs(rule, type),
      runway: rwy,
      spawnWaypoint: rule.spawnWaypoint,
      preEntryNm: hasNewFields ? effPre : +rule.preEntryNm || 0,
      fpRoute: fpR,
      simRoute: simR,
      starRoute: rule.simRouteTemplate || "",
      start: Math.round(startMin * 10) / 10,
      reqAltWpt: rule.reqAltWpt,
      reqAltVal: rule.reqAltVal,
      isDeparture: rule.isDeparture,
      ruleId: rule.id,
      ...(hasNewFields ? { spawnMode: "waypoint" } : {}),
    });
  }
  return {
    aircraft: out,
    error: null,
    warning:
      excludedTmpl > 0
        ? `${excludedTmpl} aircraft skipped — no route to derive the inbound leg from (set an FP route template; they would spawn exactly on ${rule.spawnWaypoint})`
        : null,
  };
}
