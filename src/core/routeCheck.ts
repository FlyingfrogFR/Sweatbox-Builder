// routeCheck.ts — an IFPS-STYLE check of the pool's flight plans against the
// navdata the user loaded (7.13.0).
//
// It is NOT a Eurocontrol validation and never says it is. Automated IFPS
// (NM B2B validateFlightPlan) is open only to certified operational
// stakeholders, and the public NOP's IFPUV is browser-only — so the app checks
// what its own data can judge, and fplText() hands a plan to the mentor to
// paste into the NOP when they want the real verdict.
//
// What it judges:
//   - item 15 syntax: speed/level groups, point / lat-long / bearing-distance
//     forms, DCT next to airways, runway suffixes, placeholder words;
//   - points the loaded navdata does not know, but ONLY where the route is
//     inside the user's own FIRs (both resolved neighbours inside) — a French
//     sector file cannot judge a fix over Spain, so those are counted as
//     "outside your navdata", never flagged;
//   - cruise level, aerodrome and type formalities; a STAR whose number
//     differs from the loaded ESE; a route that doubles back on itself.
//
// Pure and read-only: nothing here edits an entry, and nothing reaches the
// generators, so every scenario still generates byte for byte. Results are
// cached per entry object inside the context, which is rebuilt only when the
// navdata changes — pool updates keep untouched entries' identity.

import { bearingBetween, destinationPoint, distanceNm, insideFir } from "./geo";
import { TYPE_CATS } from "./tables";

export type FindingSev = "err" | "warn";
export interface RouteFinding {
  sev: FindingSev;
  code: string;
  msg: string;
}
/** ok · warn (!) · err (×) · vfr (not checked) · out (nothing inside the
 *  navdata to judge) · unchecked (no navdata loaded: syntax only). */
export type RouteCheckStatus = "ok" | "warn" | "err" | "vfr" | "out" | "unchecked";
export interface RouteCheckResult {
  status: RouteCheckStatus;
  findings: RouteFinding[];
  /** Route points found in the navdata. */
  checked: number;
  /** Named points not judged because the route is outside the loaded FIRs there. */
  outside: number;
}

type Pt = { lat: number; lon: number };

export interface RouteCheckCtx {
  hasNav: boolean;
  /** "geometry": FIR outlines with sector ordinals (v10 ESE); "span": no usable
   *  outline, so only points between two resolved ones are judged. */
  coverage: "geometry" | "span";
  /** The ESE was parsed before 7.12 (outlines without sector ordinals). */
  staleEse: boolean;
  homePrefix: string;
  wp: Map<string, Pt[]>;
  apt: Map<string, Pt>;
  starsByApt: Map<string, string[]>;
  inside: (p: Pt) => boolean;
  cache: WeakMap<object, RouteCheckResult>;
}

// ---------------------------------------------------------------- tokens ---
const SPEED_LEVEL = /^(N\d{4}|K\d{4}|M\d{3})(F\d{3}|A\d{3}|S\d{4}|M\d{4}|VFR)$/;
const LATLON = /^(\d{2})(\d{2})?(\d{2})?([NS])(\d{3})(\d{2})?(\d{2})?([EW])$/;
const BRG_DIST = /^([A-Z]{2,5})(\d{3})(\d{3})$/;
// Airway designators only (UN858, UL612, UT10, T163, Y111, A1). Coded points
// such as PG267 or BL410 do not match and are judged as points.
const AIRWAY = /^(U[ABGHJLMNPQRTVWYZ]|[ABGHJLMNPQRTVWYZ])\d{1,3}[A-Z]?$/;
const CODED = /^[A-Z]{1,5}\d{1,4}[A-Z]?$/;
const NAT = /^NAT[A-Z]$/;
const PROC = /^[A-Z]{2,5}\d[A-Z]?$/;
const NAME = /^[A-Z]{2,5}$/;
const RUNWAY = /^(RWY?)?\d{2}[LRC]?$/;
const RULES = new Set(["VFR", "IFR", "OAT", "GAT"]);
const ICAO4 = /^[A-Z]{4}$/;
const TYPE = /^[A-Z][A-Z0-9]{1,3}$/;

type Kind =
  | "spdlvl" // the initial speed/level group
  | "dct"
  | "rules" // VFR / IFR / OAT / GAT change
  | "trunc" // T
  | "sid"
  | "star"
  | "awy" // airway or NAT track: unverifiable here
  | "point" // a significant point (resolved or not)
  | "apt" // an aerodrome written into the route
  | "bad";

interface Tok {
  raw: string;
  base: string;
  kind: Kind;
  pt?: Pt; // resolved position
  named?: boolean; // a name the navdata could know (judged for "unknown")
  level?: string; // F350 / A045 … from the initial group
}

const latLonOf = (m: RegExpMatchArray): Pt => {
  const lat = +m[1] + (+m[2] || 0) / 60 + (+m[3] || 0) / 3600;
  const lon = +m[5] + (+m[6] || 0) / 60 + (+m[7] || 0) / 3600;
  return { lat: m[4] === "S" ? -lat : lat, lon: m[8] === "W" ? -lon : lon };
};

const nearest = (cands: Pt[], from: Pt | null) => {
  if (!from || cands.length < 2) return cands[0];
  let best = cands[0],
    bd = Infinity;
  for (const c of cands) {
    const d = distanceNm(from.lat, from.lon, c.lat, c.lon);
    if (d < bd) ((bd = d), (best = c));
  }
  return best;
};

/** Split and classify a route the way IFPS reads item 15. Every token comes
 *  back — a rejected one as kind "bad", raw text kept — so the FPL copied for
 *  the NOP is the pool's route, not a repaired one. */
function tokenize(route: string, entry: any, ctx: RouteCheckCtx | null, findings: RouteFinding[]) {
  const raws = String(route || "")
    .trim()
    .toUpperCase()
    .split(/\s+/)
    .filter(Boolean);
  const origin = String(entry.origin || "").toUpperCase();
  const dest = String(entry.dest || "").toUpperCase();
  const baseOf = (r: string) => r.split("/")[0];
  // Where the route really starts and ends: past an opening speed/level group,
  // the departure aerodrome (with or without a runway) and DCT; before the
  // arrival aerodrome, a runway, DCT or the truncation T. A SID sits at the
  // start, a STAR at the end.
  let startIdx = 0;
  if (raws[0] && !raws[0].includes("/") && SPEED_LEVEL.test(raws[0])) startIdx = 1;
  while (startIdx < raws.length && [origin, "DCT"].includes(baseOf(raws[startIdx]))) startIdx++;
  let endIdx = raws.length - 1;
  while (
    endIdx > startIdx &&
    ([dest, "DCT", "T"].includes(baseOf(raws[endIdx])) || /^RWY?\d{2}[LRC]?$/.test(raws[endIdx]))
  )
    endIdx--;
  const out: Tok[] = [];
  let prevPt: Pt | null = null;
  raws.forEach((raw, i) => {
    const [base, ...rest] = raw.split("/");
    const suffix = rest.join("/");
    const last = i === raws.length - 1;
    const t: Tok = { raw, base, kind: "bad" };
    const bad = (msg: string, code = "SYN") => {
      findings.push({ sev: "err", code, msg });
      out.push(t);
    };
    if (suffix) {
      if (RUNWAY.test(suffix) || (ICAO4.test(base) && /^\d/.test(suffix))) {
        findings.push({
          sev: "err",
          code: "RWY",
          msg: `${raw}: a runway does not belong in the route`,
        });
        out.push({ ...t, kind: ICAO4.test(base) ? "apt" : "point" });
        return;
      }
      if (!SPEED_LEVEL.test(suffix)) {
        findings.push({
          sev: "err",
          code: "SYN",
          msg: `${raw}: "/${suffix}" is not a speed/level change (e.g. /N0450F350)`,
        });
      }
    }
    if (!suffix && i === 0 && SPEED_LEVEL.test(base)) {
      const lv = base.match(SPEED_LEVEL)![2];
      out.push({ ...t, kind: "spdlvl", level: lv });
      return;
    }
    if (SPEED_LEVEL.test(base))
      return bad(`${raw}: a speed/level group must follow a point (POINT/${base})`);
    if (base === "DCT") return out.push({ ...t, kind: "dct" });
    if (RULES.has(base)) return out.push({ ...t, kind: "rules" });
    if (base === "T" && last) return out.push({ ...t, kind: "trunc" });
    if (base === "SID" || base === "STAR")
      return bad(`"${base}" is a placeholder — file the procedure name or leave it out`);
    const ll = base.match(LATLON);
    if (ll && !ll[2] === !ll[6] && !ll[3] === !ll[7]) {
      const pt = latLonOf(ll);
      prevPt = pt;
      return out.push({ ...t, kind: "point", pt });
    }
    const cands = ctx?.wp.get(base);
    if (cands?.length) {
      const pt = nearest(cands, prevPt);
      prevPt = pt;
      return out.push({ ...t, kind: "point", pt, named: true });
    }
    if (ICAO4.test(base) && (base === origin || base === dest || ctx?.apt.has(base))) {
      findings.push({
        sev: "warn",
        code: "APT",
        msg: `${base}: an aerodrome does not belong in the route`,
      });
      const pt = ctx?.apt.get(base);
      return out.push({ ...t, kind: "apt", pt });
    }
    if (/^RWY?\d{2}[LRC]?$/.test(base))
      return bad(`${raw}: a runway does not belong in the route`, "RWY");
    if (NAT.test(base)) return out.push({ ...t, kind: "awy" });
    const bd = base.match(BRG_DIST);
    if (bd) {
      const nav = ctx?.wp.get(bd[1]);
      const pt = nav?.length
        ? destinationPoint(nearest(nav, prevPt).lat, nearest(nav, prevPt).lon, +bd[2], +bd[3])
        : undefined;
      if (pt) prevPt = pt;
      return out.push({ ...t, kind: "point", pt });
    }
    if (PROC.test(base) && (i === startIdx || i === endIdx))
      return out.push({ ...t, kind: i === startIdx ? "sid" : "star" });
    if (AIRWAY.test(base)) return out.push({ ...t, kind: "awy" });
    // A name the navdata could know: letters (OKIPA, TOU) or a coded point
    // (PG267, BL410) — judged like any point, inside the home FIRs only.
    if (NAME.test(base) || CODED.test(base)) return out.push({ ...t, kind: "point", named: true });
    bad(
      /^[A-Z0-9]+$/.test(base)
        ? `${base}: not a valid point, airway or procedure name`
        : `${raw}: not a valid route item`,
    );
  });
  return out;
}

// ------------------------------------------------------------------ ctx ---
export function buildRouteCheckCtx({
  waypoints = [],
  airports = [],
  firBounds = {},
  stars = [],
}: {
  waypoints?: any[];
  airports?: any[];
  firBounds?: Record<string, number[][]>;
  stars?: any[];
}): RouteCheckCtx {
  const wp = new Map<string, Pt[]>();
  for (const w of waypoints || []) {
    const n = String(w?.name || "").toUpperCase();
    if (!n || !isFinite(+w.lat) || !isFinite(+w.lon)) continue;
    const list = wp.get(n) || [];
    list.push({ lat: +w.lat, lon: +w.lon });
    wp.set(n, list);
  }
  const apt = new Map<string, Pt>();
  const prefixCount = new Map<string, number>();
  for (const a of airports || []) {
    const n = String(a?.name || "").toUpperCase();
    if (!n || !isFinite(+a.lat) || !isFinite(+a.lon)) continue;
    apt.set(n, { lat: +a.lat, lon: +a.lon });
    prefixCount.set(n.slice(0, 2), (prefixCount.get(n.slice(0, 2)) || 0) + 1);
  }
  const firs = Object.keys(firBounds || {});
  if (!prefixCount.size)
    for (const f of firs) prefixCount.set(f.slice(0, 2), (prefixCount.get(f.slice(0, 2)) || 0) + 1);
  const homePrefix = [...prefixCount.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || "";
  // Judge only the user's own FIRs: an ESE may outline its neighbours too,
  // whose fixes the sector file never carries.
  const home = firs.filter((f) => f.startsWith(homePrefix));
  const segs = (home.length ? home : firs).map((f) => firBounds[f] || []);
  const hasOrdinals = segs.some((s) => s.some((sg) => sg.length > 6));
  const insideCache = new Map<string, boolean>();
  const inside = (p: Pt) => {
    const k = `${p.lat.toFixed(4)},${p.lon.toFixed(4)}`;
    let v = insideCache.get(k);
    if (v === undefined) {
      v = segs.some((s) => insideFir(p, s));
      insideCache.set(k, v);
    }
    return v;
  };
  const starsByApt = new Map<string, string[]>();
  for (const s of stars || []) {
    const a = String(s?.airport || "").toUpperCase();
    const n = String(s?.name || "").toUpperCase();
    if (!a || !n) continue;
    const list = starsByApt.get(a) || [];
    if (!list.includes(n)) list.push(n);
    starsByApt.set(a, list);
  }
  return {
    hasNav: wp.size > 0,
    coverage: hasOrdinals ? "geometry" : "span",
    staleEse: firs.length > 0 && !hasOrdinals,
    homePrefix,
    wp,
    apt,
    starsByApt,
    inside,
    cache: new WeakMap(),
  };
}

// ---------------------------------------------------------------- check ---
const procBase = (n: string) => n.replace(/\d[A-Z]?$/, "");

function judge(entry: any, ctx: RouteCheckCtx): RouteCheckResult {
  const findings: RouteFinding[] = [];
  const route = String(entry?.route || "").trim();
  const origin = String(entry?.origin || "").toUpperCase();
  const dest = String(entry?.dest || "").toUpperCase();
  const fl = Math.round(+entry?.cruiseFL || 0);

  // VFR: the flight rules the import kept, a route that opens with VFR, or an
  // ICAO VFR item 15 (a speed/level group whose level is VFR: N0100VFR).
  if (
    entry?.flightRules === "V" ||
    /^VFR(\s|$)/i.test(route) ||
    /^(N\d{4}|K\d{4}|M\d{3})VFR(\s|$)/i.test(route)
  )
    return { status: "vfr", findings: [], checked: 0, outside: 0 };

  // ---- formalities
  if (!TYPE.test(String(entry?.type || "").toUpperCase()))
    findings.push({
      sev: "err",
      code: "TYP",
      msg: entry?.type ? `Type "${entry.type}" is not an ICAO type designator` : "No aircraft type",
    });
  for (const [label, code] of [
    ["DEP", origin],
    ["ARR", dest],
  ] as const) {
    if (!ICAO4.test(code))
      findings.push({
        sev: "err",
        code: "AD",
        msg: code ? `${label} "${code}" is not a 4-letter ICAO code` : `No ${label} aerodrome`,
      });
    else if (ctx.hasNav && ctx.apt.size && code.startsWith(ctx.homePrefix) && !ctx.apt.has(code))
      findings.push({ sev: "warn", code: "AD", msg: `${code} is not in your sector file` });
  }
  if (!fl) findings.push({ sev: "err", code: "RFL", msg: "No cruise level" });
  else if (entry?.flDefaulted)
    findings.push({
      sev: "warn",
      code: "RFL",
      msg: `The filed plan had no usable cruise level — FL${fl} was assumed`,
    });
  else if (fl > 195 && fl % 10)
    findings.push({
      sev: "warn",
      code: "RFL",
      msg: `FL${fl}: above FL195 a cruise level ends in 0`,
    });

  if (!route) {
    findings.push({ sev: "err", code: "RTE", msg: "No route" });
    return finish(findings, 0, 0, ctx);
  }

  const toks = tokenize(route, entry, ctx, findings);

  // ---- the initial speed/level group against the cruise level
  const lv = toks[0]?.kind === "spdlvl" ? toks[0].level || "" : "";
  if (fl && /^[FA]\d{3}$/.test(lv) && +lv.slice(1) !== fl)
    findings.push({
      sev: "warn",
      code: "RFL",
      msg: `The route starts at ${lv} but the cruise level is FL${fl}`,
    });

  // ---- structure
  for (let i = 1; i < toks.length; i++) {
    const a = toks[i - 1],
      b = toks[i];
    if (a.kind === "dct" && b.kind === "dct")
      findings.push({ sev: "err", code: "SYN", msg: "DCT DCT: one DCT between two points" });
    else if (a.kind === "awy" && b.kind === "dct")
      findings.push({
        sev: "err",
        code: "SYN",
        msg: `${a.base} DCT: an airway must end at a point`,
      });
    else if (a.kind === "dct" && b.kind === "awy" && i > 1)
      findings.push({
        sev: "err",
        code: "SYN",
        msg: `DCT ${b.base}: an airway must start at a point`,
      });
    else if (a.kind === "point" && b.kind === "point" && a.base === b.base)
      findings.push({ sev: "warn", code: "DUP", msg: `${a.base} twice in a row` });
  }

  // ---- points the navdata should know
  let checked = 0,
    outside = 0;
  if (ctx.hasNav) {
    // The departure and arrival aerodromes anchor the ends, so a typo in the
    // first fix after a French airport is still judged.
    type Node = { tok?: Tok; pt?: Pt };
    const nodes: Node[] = [];
    const o = ctx.apt.get(origin);
    if (o) nodes.push({ pt: o });
    for (const t of toks) if (t.kind === "point") nodes.push({ tok: t, pt: t.pt });
    const d = ctx.apt.get(dest);
    if (d) nodes.push({ pt: d });
    const resolvedIdx = nodes.map((n, i) => (n.pt ? i : -1)).filter((i) => i >= 0);
    const inHome = (p: Pt) => ctx.coverage === "span" || ctx.inside(p);
    // The way between two known points stays inside the home FIRs — a route
    // can leave and come back (Nice → Basel via Italy and Switzerland), and
    // the fixes on the way out are the neighbour's, not a typo.
    const pathHome = (a: Pt, b: Pt) => {
      if (ctx.coverage === "span") return true;
      const d = distanceNm(a.lat, a.lon, b.lat, b.lon),
        brg = bearingBetween(a.lat, a.lon, b.lat, b.lon),
        n = Math.ceil(d / 10);
      for (let k = 1; k < n; k++)
        if (!ctx.inside(destinationPoint(a.lat, a.lon, brg, (d * k) / n))) return false;
      return true;
    };
    const unknown: string[] = [];
    nodes.forEach((n, i) => {
      if (!n.tok) return;
      if (n.pt) {
        if (n.tok.named) checked++;
        return;
      }
      if (!n.tok.named) return;
      const prev = [...resolvedIdx].reverse().find((j) => j < i);
      const next = resolvedIdx.find((j) => j > i);
      if (prev === undefined || next === undefined) return void outside++;
      const A = nodes[prev].pt!,
        B = nodes[next].pt!;
      if (inHome(A) && inHome(B) && pathHome(A, B)) unknown.push(n.tok.base);
      else outside++;
    });
    for (const u of [...new Set(unknown)])
      findings.push(
        ctx.coverage === "geometry"
          ? { sev: "err", code: "PT", msg: `${u} is not in your navdata — a typo or an old name?` }
          : {
              sev: "warn",
              code: "PT",
              msg: `${u} is not in your navdata — a typo or an old name? (re-load your .ese for a firmer check)`,
            },
      );

    // A route that touches the user's airspace but where nothing resolves.
    const touches = (o && inHome(o)) || (d && inHome(d));
    if (!checked && !unknown.length && touches && toks.some((t) => t.kind === "point"))
      findings.push({
        sev: "warn",
        code: "PT",
        msg: "None of this route's points is in your navdata",
      });

    // ---- doubling back: three consecutive resolved points, both legs real
    const pts = toks.filter((t) => t.kind === "point");
    for (let i = 2; i < pts.length; i++) {
      const [a, b, c] = [pts[i - 2], pts[i - 1], pts[i]];
      if (!a.pt || !b.pt || !c.pt) continue;
      if (!inHome(b.pt)) continue;
      const d1 = distanceNm(a.pt.lat, a.pt.lon, b.pt.lat, b.pt.lon);
      const d2 = distanceNm(b.pt.lat, b.pt.lon, c.pt.lat, c.pt.lon);
      if (d1 < 5 || d2 < 5 || d1 > 400 || d2 > 400) continue;
      const turn = Math.abs(
        ((bearingBetween(b.pt.lat, b.pt.lon, c.pt.lat, c.pt.lon) -
          bearingBetween(a.pt.lat, a.pt.lon, b.pt.lat, b.pt.lon) +
          540) %
          360) -
          180,
      );
      if (turn > 150)
        findings.push({
          sev: "warn",
          code: "GEO",
          msg: `The route doubles back at ${b.base} (${a.base} → ${b.base} → ${c.base})`,
        });
    }
  }

  // ---- a STAR the loaded ESE knows under another number
  // The STAR is wherever the route really ends — an arrival aerodrome written
  // after it does not hide it.
  const lastTok = toks.find((t) => t.kind === "star");
  const known = ctx.starsByApt.get(dest);
  if (lastTok?.kind === "star" && known?.length && !known.includes(lastTok.base)) {
    const same = known.filter((n) => procBase(n) === procBase(lastTok.base));
    if (same.length)
      findings.push({
        sev: "warn",
        code: "STAR",
        msg: `${lastTok.base} differs from your navdata (${same.join(", ")})`,
      });
  }

  return finish(findings, checked, outside, ctx);
}

function finish(
  findings: RouteFinding[],
  checked: number,
  outside: number,
  ctx: RouteCheckCtx,
): RouteCheckResult {
  const status: RouteCheckStatus = findings.some((f) => f.sev === "err")
    ? "err"
    : findings.length
      ? "warn"
      : !ctx.hasNav
        ? "unchecked"
        : checked
          ? "ok"
          : "out";
  return { status, findings, checked, outside };
}

/**
 * The first error that makes the ROUTE incorrect — what the deck asks about
 * before a flight is used. Formalities (type, aerodromes, cruise level) stay
 * marked in the pool but never ask; for rules, which fill an empty route from
 * the template, "No route" does not ask either.
 */
export function routeError(r: RouteCheckResult, opts: { rules?: boolean } = {}) {
  return (
    r.findings.find(
      (f) =>
        f.sev === "err" && ["SYN", "PT", "RWY", ...(opts.rules ? [] : ["RTE"])].includes(f.code),
    ) || null
  );
}

/** The route check of one pool entry — cached per entry object. */
export function checkPoolEntry(entry: any, ctx: RouteCheckCtx): RouteCheckResult {
  if (!entry || typeof entry !== "object") return judge({}, ctx);
  const hit = ctx.cache.get(entry);
  if (hit) return hit;
  const r = judge(entry, ctx);
  ctx.cache.set(entry, r);
  return r;
}

/** The chip's hover text: every finding, what was not judged, and the label. */
export function routeCheckTitle(r: RouteCheckResult, ctx: RouteCheckCtx): string {
  const lines = r.findings.map((f) => `${f.sev === "err" ? "×" : "!"} ${f.msg}`);
  if (r.status === "vfr") lines.push("VFR flight plan — not checked");
  if (r.status === "ok") lines.push(`✓ ${r.checked} point${r.checked === 1 ? "" : "s"} checked`);
  if (r.status === "out")
    lines.push("No point of this route is in your navdata — nothing to judge");
  if (r.status === "unchecked") lines.push("No navdata loaded — only the syntax was checked");
  if (r.outside)
    lines.push(`${r.outside} point${r.outside === 1 ? "" : "s"} outside your navdata (not judged)`);
  if (ctx.staleEse && ctx.hasNav)
    lines.push("Your ESE was parsed by an older version — re-load it for a firmer check");
  lines.push("IFPS-style check against your sector files — not a Eurocontrol validation");
  return lines.join("\n");
}

// ------------------------------------------------------------ FPL text ---
// Item 9's wake category, ICAO Doc 8643 — its own table: the app's TYPE_CATS
// groups types for traffic generation (B748 with the A380, no GA designators).
// The heavies are the H designators of Doc 8643 a sweatbox can meet — every
// one the public AircraftPerformance.txt defines — military ones included:
// the export writes the aircraft field in ICAO form (perf.ts aircraftField),
// where an A339 or an A400 written M would be wrong.
const WTC_J = new Set(["A388"]);
// prettier-ignore
const WTC_H = new Set([
  ...TYPE_CATS.H.types,
  "A30B", "A310", "A337", "A338", "A339", "A342", "A358", "A3ST", "A400",
  "A124", "A225", "AN22", "AN70",
  "B703", "B748", "B74D", "B74R", "BLCF", "BSCA", "B778", "B52", "B1", "B2",
  "DC10", "DC85", "DC86", "DC87",
  "L101", "C5", "C5M", "C141",
  "C17", "C135", "K35R", "K35E", "E3CF", "E3TF", "E6", "E767", "R135",
  "IL62", "IL76", "IL78", "IL86", "IL96", "A50",
  "T144", "T160", "TU95",
  "VC10", "Y20", "CONC",
]);
const WTC_L = new Set([
  ...TYPE_CATS.L.types,
  "P28A",
  "P28B",
  "P28R",
  "PA32",
  "PA46",
  "DR40",
  "DR10",
  "TB10",
  "TB20",
  "C150",
  "C152",
  "C177",
  "C206",
  "C210",
  "DA20",
  "DA40",
  "SR20",
  "BE36",
  "BE58",
  "M20P",
  "M20T",
  "C25A",
  "C25B",
  "C25C",
  "E50P",
  "PC6T",
  "AT3T",
]);
/** Item 10 of the plans the app writes: the IFPS text and the scenario file's
 *  aircraft field in ICAO form. The W is RVSM, the Y 8.33 kHz. */
export const ICAO_EQUIPMENT = "SDE3FGHIJ1RWY/LB1";
export const wtcOf = (type: string): string | null => {
  const t = String(type || "").toUpperCase();
  if (WTC_J.has(t)) return "J";
  if (WTC_H.has(t)) return "H";
  if (WTC_L.has(t)) return "L";
  if (TYPE_CATS.M.types.includes(t)) return "M";
  return null;
};

/**
 * The entry as an ICAO FPL message, ready to paste into the public NOP's IFPUV
 * (Flight Planning → free text). Item 15 is the pool's own route — every token
 * kept, the ones the local check rejects included, so IFPS judges what the
 * pool holds; only the aerodromes written at its ends go (they are items 13
 * and 16) and DCT goes back between two bare points. Equipment and item 18 are
 * marked placeholders — the pool does not keep them — and the date is
 * tomorrow, within IFPUV's 120 h window. `notes` lists what the mentor should
 * know; they are plain text.
 */
export function fplText(
  entry: any,
  ctx?: RouteCheckCtx | null,
  now: Date = new Date(),
): { text: string; notes: string[] } {
  const notes: string[] = [];
  const cs = String(entry?.callsign || "").toUpperCase();
  if (cs.length > 7) notes.push(`${cs} is longer than 7 characters — IFPS will refuse it`);
  const type = String(entry?.type || "ZZZZ").toUpperCase();
  let wtc = wtcOf(type);
  if (!wtc) {
    wtc = "M";
    notes.push(`Wake category M assumed for ${type}`);
  }
  const origin = String(entry?.origin || "ZZZZ").toUpperCase();
  const dest = String(entry?.dest || "ZZZZ").toUpperCase();
  const fl = Math.round(+entry?.cruiseFL || 0);
  const route = String(entry?.route || "");
  const findings: RouteFinding[] = [];
  let toks = tokenize(route, entry, ctx || null, findings);
  let group = "";
  if (toks[0]?.kind === "spdlvl") group = toks.shift()!.raw;
  const dropped = toks.filter((t, i, a) => t.kind === "apt" && (i === 0 || i === a.length - 1));
  toks = toks.filter((t) => !dropped.includes(t));
  if (dropped.length)
    notes.push(
      `${dropped.map((t) => t.raw).join(" and ")} left out of the route — aerodromes go in items 13 and 16`,
    );
  // Item 8: the flight rules the import kept, else IFR switching to VFR when
  // the route says so.
  const fr = String(entry?.flightRules || "").toUpperCase();
  const hasVfr = toks.some((t) => t.kind === "rules" && t.base === "VFR") || /VFR$/.test(group);
  const rules = /^[IVYZ]$/.test(fr) ? fr : hasVfr ? "Y" : "I";
  if (rules === "V") notes.push("VFR flight plan — IFPS processes only the IFR part of a flight");
  const speed = wtc === "L" ? "N0250" : "N0450";
  if (!group) group = `${speed}F${String(fl || 350).padStart(3, "0")}`;
  // IFPS looks for an airway between two points with nothing between them —
  // put the DCT back that a STRIP DCT may have removed.
  const parts: string[] = [];
  toks.forEach((t, i) => {
    const prev = toks[i - 1];
    if (prev && prev.kind === "point" && t.kind === "point") parts.push("DCT");
    parts.push(t.raw);
  });
  const kt = +(group.match(/^N(\d{4})/)?.[1] || 0) || (wtc === "L" ? 250 : 450);
  const o = ctx?.apt.get(origin),
    d = ctx?.apt.get(dest);
  let eet = "0100";
  if (o && d) {
    const mins = Math.max(
      10,
      Math.round(((distanceNm(o.lat, o.lon, d.lat, d.lon) * 1.1) / kt) * 60),
    );
    eet = `${String(Math.floor(mins / 60)).padStart(2, "0")}${String(mins % 60).padStart(2, "0")}`;
  }
  const tomorrow = new Date(now.getTime() + 864e5);
  const dof =
    String(tomorrow.getUTCFullYear()).slice(2) +
    String(tomorrow.getUTCMonth() + 1).padStart(2, "0") +
    String(tomorrow.getUTCDate()).padStart(2, "0");
  notes.push("Equipment and PBN are placeholders — the pool does not keep them");
  const text = [
    `(FPL-${cs || "ZZZZZ"}-${rules}${rules === "V" ? "G" : "S"}`,
    `-${type}/${wtc}-${ICAO_EQUIPMENT}`,
    `-${origin}1200`,
    `-${[group, ...parts].join(" ")}`,
    `-${dest}${eet}`,
    `-PBN/A1B1C1D1L1O1S2 DOF/${dof})`,
  ].join("\n");
  return { text, notes };
}
