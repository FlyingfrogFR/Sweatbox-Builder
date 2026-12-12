// engine.ts — the scenario preview engine: parsing, route resolution, replay,
// checks. Ported from the standalone scenario tester's engine.js (PREVIEW
// tray v1). Pure functions with no DOM access and NO imports, so the web page
// and the app can share this one file later. Keep the logic line for line with
// engine.js: the only deltas are ES exports in place of the IIFE and loose types.

export const D2R = Math.PI / 180;
export const R_NM = 3440.065;
const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
// signed a minus b, -180..180
export const angDiff = (a: number, b: number) => ((a - b + 540) % 360) - 180;

export interface NavFix {
  lat: number;
  lon: number;
  kind: string;
}
export interface Nav {
  fixes: Map<string, NavFix[]>;
  airports: Map<string, { lat: number; lon: number }>;
  runways: any[];
  airways: Map<string, any[]>;
  procs: Map<string, any[]>;
  counts: Record<string, number>;
  _coordName?: Map<string, string> | null;
}
export interface Track {
  t0: number;
  dt: number;
  n: number;
  endStep: number;
  lat?: Float32Array;
  lon?: Float32Array;
  alt?: Float32Array;
  hdg?: Float32Array;
  gs?: Float32Array;
  wp?: Uint16Array;
  cat?: string;
}

// ---------- geometry ----------
// N049.00.35.000 | E002.32.52.000 | 49.0266380 | -2.5
export function parseCoord(s: any): number {
  if (s == null) return NaN;
  s = String(s).trim();
  const m = /^([NSEW])\s*(\d{1,3})\.(\d{1,2})\.(\d{1,2})(?:\.(\d+))?$/i.exec(s);
  if (m) {
    const v = +m[2] + +m[3] / 60 + (+m[4] + (m[5] ? parseFloat("0." + m[5]) : 0)) / 3600;
    return /[SW]/i.test(m[1]) ? -v : v;
  }
  return /^[+-]?\d+(\.\d+)?$/.test(s) ? parseFloat(s) : NaN;
}
export function distNM(lat1: number, lon1: number, lat2: number, lon2: number) {
  const a =
    Math.sin(((lat2 - lat1) * D2R) / 2) ** 2 +
    Math.cos(lat1 * D2R) * Math.cos(lat2 * D2R) * Math.sin(((lon2 - lon1) * D2R) / 2) ** 2;
  return 2 * R_NM * Math.asin(Math.min(1, Math.sqrt(a)));
}
export function bearing(lat1: number, lon1: number, lat2: number, lon2: number) {
  const y = Math.sin((lon2 - lon1) * D2R) * Math.cos(lat2 * D2R);
  const x =
    Math.cos(lat1 * D2R) * Math.sin(lat2 * D2R) -
    Math.sin(lat1 * D2R) * Math.cos(lat2 * D2R) * Math.cos((lon2 - lon1) * D2R);
  return (Math.atan2(y, x) / D2R + 360) % 360;
}
export function destPoint(lat: number, lon: number, brg: number, d: number): [number, number] {
  const dr = d / R_NM,
    b = brg * D2R,
    la = lat * D2R;
  const la2 = Math.asin(Math.sin(la) * Math.cos(dr) + Math.cos(la) * Math.sin(dr) * Math.cos(b));
  const lo2 =
    lon * D2R +
    Math.atan2(
      Math.sin(b) * Math.sin(dr) * Math.cos(la),
      Math.cos(dr) - Math.sin(la) * Math.sin(la2),
    );
  return [la2 / D2R, lo2 / D2R];
}
function eachLine(text: string, fn: (line: string) => void) {
  let i = 0;
  const n = text.length;
  while (i < n) {
    let j = text.indexOf("\n", i);
    if (j < 0) j = n;
    let line = text.slice(i, j);
    if (line.charCodeAt(line.length - 1) === 13) line = line.slice(0, -1);
    fn(line);
    i = j + 1;
  }
}

// ---------- sector file (.sct) ----------
export function emptyNav(): Nav {
  return {
    fixes: new Map(),
    airports: new Map(),
    runways: [],
    airways: new Map(),
    procs: new Map(),
    counts: { vor: 0, ndb: 0, fix: 0, airport: 0, runway: 0, airwaySeg: 0, proc: 0 },
  };
}
export function addFix(nav: Nav, name: string, lat: number, lon: number, kind: string) {
  if (!isFinite(lat) || !isFinite(lon)) return false;
  name = name.toUpperCase();
  let a = nav.fixes.get(name);
  if (!a) nav.fixes.set(name, (a = []));
  // same place
  for (const p of a)
    if (Math.abs(p.lat - lat) < 0.002 && Math.abs(p.lon - lon) < 0.003) return true;
  a.push({ lat, lon, kind });
  return true;
}
export function parseSct(text: string, nav?: Nav) {
  nav = nav || emptyNav();
  const WANT: Record<string, number> = {
    "[VOR]": 1,
    "[NDB]": 1,
    "[FIXES]": 1,
    "[AIRPORT]": 1,
    "[RUNWAY]": 1,
    "[LOW AIRWAY]": 1,
    "[HIGH AIRWAY]": 1,
  };
  const pending: string[][] = [];
  let sec = "";
  eachLine(text, (raw) => {
    if (!raw) return;
    if (raw.charCodeAt(0) === 91) {
      const k = raw.indexOf("]");
      sec = (k > 0 ? raw.slice(0, k + 1) : raw).trim().toUpperCase();
      return;
    }
    if (!WANT[sec]) return;
    const sc = raw.indexOf(";");
    const line = (sc >= 0 ? raw.slice(0, sc) : raw).trim();
    if (!line) return;
    const t = line.split(/\s+/);
    if (sec === "[VOR]" || sec === "[NDB]") {
      if (
        t.length >= 4 &&
        addFix(nav, t[0], parseCoord(t[2]), parseCoord(t[3]), sec === "[VOR]" ? "vor" : "ndb")
      )
        nav.counts[sec === "[VOR]" ? "vor" : "ndb"]++;
    } else if (sec === "[FIXES]") {
      if (t.length >= 3 && addFix(nav, t[0], parseCoord(t[1]), parseCoord(t[2]), "fix"))
        nav.counts.fix++;
    } else if (sec === "[AIRPORT]") {
      if (t.length >= 4) {
        const lat = parseCoord(t[2]),
          lon = parseCoord(t[3]);
        if (isFinite(lat) && isFinite(lon)) {
          nav.airports.set(t[0].toUpperCase(), { lat, lon });
          nav.counts.airport++;
        }
      }
    } else if (sec === "[RUNWAY]") {
      if (t.length >= 8) {
        const p = [parseCoord(t[4]), parseCoord(t[5]), parseCoord(t[6]), parseCoord(t[7])];
        if (p.every(isFinite)) {
          nav.runways.push({
            a: t[0],
            b: t[1],
            hdgA: +t[2],
            hdgB: +t[3],
            latA: p[0],
            lonA: p[1],
            latB: p[2],
            lonB: p[3],
            icao: (t[8] || "").toUpperCase(),
          });
          nav.counts.runway++;
        }
      }
    } else if (t.length >= 5) pending.push(t);
  });
  // airway segment ends are coordinates or fix names
  const cands = (a: string, b: string): { lat: number; lon: number }[] => {
    const lat = parseCoord(a),
      lon = parseCoord(b);
    if (isFinite(lat) && isFinite(lon)) return [{ lat, lon }];
    return nav.fixes.get(a.toUpperCase()) || [];
  };
  for (const t of pending) {
    const A = cands(t[1], t[2]),
      B = cands(t[3], t[4]);
    if (!A.length || !B.length) continue;
    let best: any = null,
      bd = Infinity;
    for (const p of A)
      for (const q of B) {
        const d = distNM(p.lat, p.lon, q.lat, q.lon);
        if (d < bd) {
          bd = d;
          best = [p, q];
        }
      }
    const name = t[0].toUpperCase();
    let a = nav.airways.get(name);
    if (!a) nav.airways.set(name, (a = []));
    a.push(best);
    nav.counts.airwaySeg++;
  }
  nav._coordName = null;
  return nav;
}

// ---------- sector file extension (.ese) ----------
export function parseEse(text: string, nav?: Nav) {
  nav = nav || emptyNav();
  let sec = "";
  eachLine(text, (raw) => {
    if (!raw) return;
    const c = raw.charCodeAt(0);
    if (c === 91) {
      sec = raw.trim().toUpperCase();
      return;
    }
    if (c === 59 || sec !== "[SIDSSTARS]") return;
    const p = raw.split(":");
    if (p.length >= 5 && (p[0] === "SID" || p[0] === "STAR")) {
      const e = {
        type: p[0],
        icao: p[1].trim().toUpperCase(),
        rwy: p[2].trim(),
        name: p[3].trim().toUpperCase(),
        points: p[4]
          .trim()
          .split(/\s+/)
          .filter(Boolean)
          .map((s) => s.toUpperCase()),
      };
      let a = nav.procs.get(e.name);
      if (!a) nav.procs.set(e.name, (a = []));
      a.push(e);
      nav.counts.proc++;
    }
  });
  return nav;
}

// ---------- scenario file ----------
export function decodeHeading(v: number) {
  return v / 4 / 2.88;
}
export function parseScenario(text: string) {
  const scn: any = {
    ils: [],
    holdings: [],
    controllers: [],
    aircraft: [],
    airportAlt: null,
    routes: [],
    notes: [],
  };
  let ac: any = null,
    ppAll = false,
    lineNo = 0;
  eachLine(text, (raw) => {
    lineNo++;
    const line = raw.trim();
    if (!line || line.charCodeAt(0) === 59) return;
    if (line[0] === "@") {
      const p = line.split(":");
      ac = {
        line: lineNo,
        flag: p[0].slice(1),
        callsign: (p[1] || "").trim(),
        squawk: (p[2] || "").trim(),
        lat: parseCoord(p[4]),
        lon: parseCoord(p[5]),
        alt: parseFloat(p[6]),
        f8: (p[7] || "").trim(),
        f9: (p[8] || "").trim(),
        f10: (p[9] || "").trim(),
        fieldCount: p.length,
        start: 0,
        routeText: null,
        routeTokens: [],
        reqAlt: null,
        pseudo: null,
        ppAll,
        type: "",
        acftField: "",
        rules: "",
        origin: "",
        dest: "",
        cruise: 0,
        filedTas: 0,
        fpRoute: "",
        hasFp: false,
        delay: null,
      };
      const v = parseFloat(ac.f9);
      ac.hdg = isFinite(v) ? decodeHeading(v) : NaN;
      scn.aircraft.push(ac);
      ppAll = false;
      return;
    }
    if (line.startsWith("$FP")) {
      const p = line.slice(3).split(":");
      const cs = p[0].trim();
      const t =
        cs && ac && cs !== ac.callsign ? scn.aircraft.find((a: any) => a.callsign === cs) : ac;
      if (t) {
        t.hasFp = true;
        t.rules = (p[2] || "").trim();
        t.acftField = (p[3] || "").trim();
        t.type =
          t.acftField
            .split("/")
            .find(
              (s: string) => /^[A-Z][A-Z0-9]{1,3}$/.test(s) && s.length >= 2 && !/^[HMLJ]$/.test(s),
            ) || t.acftField;
        t.filedTas = parseFloat(p[4]) || 0;
        t.origin = (p[5] || "").trim().toUpperCase();
        t.cruise = parseFloat(p[8]) || 0;
        t.dest = (p[9] || "").trim().toUpperCase();
        t.fpRoute = (p[p.length - 1] || "").trim();
      }
      return;
    }
    const k = line.indexOf(":");
    const key = (k < 0 ? line : line.slice(0, k)).toUpperCase();
    const rest = k < 0 ? "" : line.slice(k + 1);
    if (key === "PSEUDOPILOT") {
      ppAll = rest.trim().toUpperCase() === "ALL";
      return;
    }
    if (key === "AIRPORT_ALT") {
      scn.airportAlt = parseFloat(rest);
      return;
    }
    if (key.startsWith("ILS")) {
      const p = rest.split(":");
      const e: any = { name: key.slice(3), lat: parseCoord(p[0]), lon: parseCoord(p[1]) };
      if (p.length >= 4) {
        e.lat2 = parseCoord(p[2]);
        e.lon2 = parseCoord(p[3]);
        e.course = bearing(e.lat, e.lon, e.lat2, e.lon2);
      } else e.course = parseFloat(p[2]);
      scn.ils.push(e);
      return;
    }
    if (key === "HOLDING") {
      const p = rest.split(":");
      scn.holdings.push({
        fix: (p[0] || "").toUpperCase(),
        inbound: parseFloat(p[1]),
        turn: parseFloat(p[2]),
      });
      return;
    }
    if (key === "CONTROLLER") {
      const p = rest.split(":");
      scn.controllers.push({ callsign: (p[0] || "").trim(), freq: (p[1] || "").trim() });
      return;
    }
    if (key === "ROUTE") {
      const p = rest.split(":");
      scn.routes.push({ name: p[0], text: p[1] || "" });
      return;
    }
    if (!ac) return;
    if (key === "$ROUTE") {
      const p = rest.split(":");
      if (p.length > 1 && p[0].trim() === ac.callsign) {
        ac.routeText = (p[1] || "").trim();
        if (p[2] != null && p[2] !== "") ac.start = parseFloat(p[2]) || 0;
        if (p[5] && p[6]) ac.reqAlt = { fix: p[5].trim().toUpperCase(), alt: parseFloat(p[6]) };
      } else ac.routeText = rest.trim();
      return;
    }
    if (key === "START") {
      ac.start = parseFloat(rest) || 0;
      return;
    }
    if (key === "DELAY") {
      const p = rest.split(":");
      ac.delay = [parseFloat(p[0]), parseFloat(p[1])];
      return;
    }
    if (key === "REQALT") {
      const p = rest.split(":");
      if (p[0] && p[0].trim())
        ac.reqAlt = { fix: p[0].trim().toUpperCase(), alt: parseFloat(p[1]) };
      return;
    }
    if (key === "INITIALPSEUDOPILOT") {
      ac.pseudo = rest.trim();
      return;
    }
  });
  for (const a of scn.aircraft) {
    const src =
      a.routeText == null || /^FPA?$/i.test(a.routeText) || a.routeText === ""
        ? a.fpRoute
        : a.routeText;
    a.routeFromFp = src !== a.routeText;
    a.routeTokens = String(src || "")
      .split(/\s+/)
      .filter((s) => s && s !== "." && s.toUpperCase() !== "DCT")
      .map((s) => {
        const q = s.toUpperCase().split("/");
        const alt = q.length > 1 ? parseFloat(q[1]) : NaN;
        return { name: q[0], alt: isFinite(alt) ? alt : null };
      });
  }
  return scn;
}

// ---------- route resolution ----------
function coordKey(p: { lat: number; lon: number }) {
  return Math.round(p.lat * 500) + ":" + Math.round(p.lon * 500);
}
function nameAt(nav: Nav, p: { lat: number; lon: number }) {
  if (!nav._coordName) {
    nav._coordName = new Map();
    for (const [name, list] of nav.fixes)
      for (const q of list) nav._coordName.set(coordKey(q), name);
  }
  return nav._coordName.get(coordKey(p)) || null;
}
export function expandAirway(nav: Nav, name: string, from: any, toCands: any[]) {
  const segs = nav.airways.get(name);
  if (!segs) return null;
  const adj = new Map<string, string[]>(),
    node = new Map<string, any>();
  const link = (a: string, b: string) => {
    let l = adj.get(a);
    if (!l) adj.set(a, (l = []));
    l.push(b);
  };
  for (const [a, b] of segs) {
    const ka = coordKey(a),
      kb = coordKey(b);
    node.set(ka, a);
    node.set(kb, b);
    link(ka, kb);
    link(kb, ka);
  }
  const start = coordKey(from);
  if (!adj.has(start)) return null;
  const goals = new Set(toCands.map(coordKey)),
    prev = new Map<string, string | null>([[start, null]]),
    q = [start];
  let hit: string | null = null;
  while (q.length) {
    const k = q.shift()!;
    if (k !== start && goals.has(k)) {
      hit = k;
      break;
    }
    for (const n of adj.get(k) || [])
      if (!prev.has(n)) {
        prev.set(n, k);
        q.push(n);
      }
  }
  if (!hit) return null;
  const path: any[] = [];
  for (let k: string | null = hit; k && k !== start; k = prev.get(k) as string | null)
    path.unshift(node.get(k));
  return path; // intermediate points, then the goal
}
// Airway designators (UN858, UL607, T163, A34). Terminal fixes such as PG501 or BO602 do not match.
export const AIRWAY_LIKE = /^(U[ABGHJLMNPQRTVWYZ]|[ABGHJLMNPQRTVWYZ])\d{1,3}[A-Z]?$/;
export function resolveRoute(ac: any, nav: Nav | null, scn?: any) {
  const pts: any[] = [],
    unresolved: any[] = [],
    dupes: any[] = [],
    skipped: any[] = [],
    toks = ac.routeTokens;
  if (!nav)
    return {
      pts,
      unresolved: toks.map((t: any) => ({ name: t.name, why: "no sector package loaded" })),
      dupes,
      skipped,
    };
  let prev: { lat: number; lon: number } = { lat: ac.lat, lon: ac.lon };
  const pick = (name: string) => {
    const c = nav.fixes.get(name);
    if (!c) return null;
    let best = c[0],
      bd = Infinity;
    for (const p of c) {
      const d = distNM(prev.lat, prev.lon, p.lat, p.lon);
      if (d < bd) {
        bd = d;
        best = p;
      }
    }
    if (c.length > 1) {
      let spread = 0;
      for (const p of c) spread = Math.max(spread, distNM(best.lat, best.lon, p.lat, p.lon));
      if (spread > 5) dupes.push({ name, count: c.length, spread: Math.round(spread) });
    }
    return best;
  };
  const ilsNames = new Set(((scn && scn.ils) || []).map((i: any) => i.name));
  for (let i = 0; i < toks.length; i++) {
    const tk = toks[i],
      name = tk.name;
    if (/^[NKM]\d{3,4}[FASM]\d{3,4}$/.test(name)) continue; // speed and level group
    const p = pick(name);
    if (p) {
      pts.push({ name, lat: p.lat, lon: p.lon, alt: tk.alt });
      prev = p;
      continue;
    }
    if (nav.airways.has(name)) {
      const nx = i + 1 < toks.length ? nav.fixes.get(toks[i + 1].name) : null;
      const path = nx && pts.length ? expandAirway(nav, name, prev, nx) : null;
      if (path) {
        for (let k = 0; k < path.length - 1; k++)
          pts.push({
            name: nameAt(nav, path[k]) || name,
            lat: path[k].lat,
            lon: path[k].lon,
            alt: null,
            via: name,
          });
      } else unresolved.push({ name, why: "airway does not join the fixes around it" });
      continue;
    }
    const procs = nav.procs.get(name);
    if (procs) {
      const want = procs.filter((e) =>
        e.type === "STAR" ? e.icao === ac.dest : e.icao === ac.origin,
      );
      const pr = want.find((e) => ilsNames.has(e.rwy)) || want[0] || procs[0];
      for (const fx of pr.points) {
        const q = pick(fx);
        if (q) {
          if (!pts.length || pts[pts.length - 1].name !== fx)
            pts.push({ name: fx, lat: q.lat, lon: q.lon, alt: null, via: name });
          prev = q;
        }
      }
      continue;
    }
    if (nav.airports.has(name)) {
      if (i === toks.length - 1 && i > 0) {
        const a = nav.airports.get(name)!;
        pts.push({ name, lat: a.lat, lon: a.lon, alt: tk.alt, airport: true });
        prev = a;
      }
      continue;
    }
    if (AIRWAY_LIKE.test(name)) {
      skipped.push({
        name,
        why: nav.airways.size ? "not in the sector file" : "no airway data loaded",
      });
      continue;
    }
    unresolved.push({ name, why: "not in the sector file" });
  }
  return { pts, unresolved, dupes, skipped };
}

// ---------- flight model ----------
const CAT: Record<string, RegExp> = {
  H: /^(A30|A31[0]|A33|A34|A35|A38|A3ST|B74|B76|B77|B78|BLCF|MD11|DC10|IL76|IL96|A124|A225|C17|C5M|KC|E767|A400)/,
  T: /^(AT4|AT7|DH8|B350|BE20|BE9|PC12|TBM|C208|SF34|E120|F50|F27|JS[34]|D228|D328|SW4|P180|C130|C295|L410|AN2[46]|ATP|SB20|B190|PC6|C212|CN35)/,
  P: /^(C1[5-9]|C20[5-7]|C21|C17[27]|C182|DR[0-9]|DA[0-9]|PA[0-9]|P28|P32|P46|SR2|BE3[356]|BE5|BE58|M20|TB[0-9]|TOBA|TAMP|RV|AA5|C42|EC[0-9]|H1[0-9]|AS[35]|R[24]4|G115|G120|CP|D140|J3|MCR|CH|ULAC|GLID|PA18|P06|C340|C414|C421|DV20|AP|WT9|SIRA)/,
  L: /^(C25|C5[0-6]|C68|C750|E50P|E55P|PC24|LJ|H25|BE40|PRM1|HDJT|SF50|C650|FA[1-5]0|F2TH|F900|GALX|G150|G280|CL30|CL35|CL60|E35L|E545|E550)/,
};
export function categoryOf(type: any) {
  type = String(type || "").toUpperCase();
  for (const k of ["H", "T", "P", "L"]) if (CAT[k].test(type)) return k;
  return "M";
}
export const PERF: Record<
  string,
  { iasLow: number; iasHigh: number; mach: number; climb: number; descent: number }
> = {
  H: { iasLow: 250, iasHigh: 300, mach: 0.83, climb: 1800, descent: 2000 },
  M: { iasLow: 250, iasHigh: 290, mach: 0.78, climb: 2000, descent: 2000 },
  L: { iasLow: 230, iasHigh: 260, mach: 0.72, climb: 2200, descent: 2000 },
  T: { iasLow: 200, iasHigh: 220, mach: 0.48, climb: 1500, descent: 1500 },
  P: { iasLow: 120, iasHigh: 120, mach: 0.3, climb: 700, descent: 700 },
};
export function tasFromIas(ias: number, alt: number) {
  const th = Math.max(0.7519, 1 - 6.8756e-6 * alt);
  const sigma = alt < 36089 ? Math.pow(th, 4.2561) : 0.2971 * Math.exp(-(alt - 36089) / 20806);
  return ias / Math.sqrt(sigma);
}
function machTas(m: number, alt: number) {
  return m * 661.47 * Math.sqrt(Math.max(0.7519, 1 - 6.8756e-6 * alt));
}
export function targetTas(perf: any, alt: number, filedTas: number) {
  let tas = Math.min(
    tasFromIas(alt < 10000 ? perf.iasLow : perf.iasHigh, alt),
    machTas(perf.mach, alt),
  );
  if (alt >= 25000 && filedTas > 0) tas = clamp(filedTas, 0.85 * tas, 1.1 * tas);
  return tas;
}

export function simulate(ac: any, route: any, opts?: any): Track {
  opts = opts || {};
  const dt = opts.dt || 2,
    perf = PERF[categoryOf(ac.type)],
    pts = route.pts,
    n = pts.length;
  let lat = ac.lat,
    lon = ac.lon,
    alt = isFinite(ac.alt) ? ac.alt : 0;
  let hdg = isFinite(ac.hdg)
    ? ((ac.hdg % 360) + 360) % 360
    : n
      ? bearing(lat, lon, pts[0].lat, pts[0].lon)
      : 0;
  let tas = targetTas(perf, alt, ac.filedTas),
    i = 0,
    sinceEnd = 0,
    tgtAlt = alt,
    vRate = 0,
    minD = Infinity,
    endStep = -1;
  const cons: { idx: number; alt: number }[] = [];
  pts.forEach((p: any, k: number) => {
    if (p.alt != null) cons.push({ idx: k, alt: p.alt });
  });
  if (ac.reqAlt && isFinite(ac.reqAlt.alt)) {
    const k = pts.findIndex((p: any) => p.name === ac.reqAlt.fix);
    if (k >= 0 && !cons.some((c) => c.idx === k)) cons.push({ idx: k, alt: ac.reqAlt.alt });
  }
  cons.sort((a, b) => a.idx - b.idx);
  const leg: number[] = [];
  for (let k = 0; k + 1 < n; k++)
    leg.push(distNM(pts[k].lat, pts[k].lon, pts[k + 1].lat, pts[k + 1].lon));
  let ci = 0;
  const maxSteps = Math.ceil((opts.maxSeconds || 3 * 3600) / dt),
    afterEnd = opts.afterEnd == null ? 300 : opts.afterEnd,
    noRoute = n === 0;
  const LAT: number[] = [],
    LON: number[] = [],
    ALT: number[] = [],
    HDG: number[] = [],
    GS: number[] = [],
    WP: number[] = [];
  for (let s = 0; s < maxSteps; s++) {
    LAT.push(lat);
    LON.push(lon);
    ALT.push(alt);
    HDG.push(hdg);
    GS.push(tas);
    WP.push(i);
    tas += clamp(targetTas(perf, alt, ac.filedTas) - tas, -1.5 * dt, 1.5 * dt);
    const omega = Math.min(3, (1091 * Math.tan(25 * D2R)) / Math.max(tas, 60)); // turn rate, degrees per second
    if (i < n) {
      const wp = pts[i],
        d = distNM(lat, lon, wp.lat, wp.lon),
        crs = bearing(lat, lon, wp.lat, wp.lon);
      let lead = 0.3;
      if (i + 1 < n) {
        const turn = Math.abs(
          angDiff(bearing(wp.lat, wp.lon, pts[i + 1].lat, pts[i + 1].lon), crs),
        );
        lead = clamp((tas / (omega * 62.832)) * Math.tan((Math.min(turn, 150) * D2R) / 2), 0.3, 6);
      }
      if (d < minD) minD = d;
      if (
        d <= lead ||
        (d < 1.5 && Math.abs(angDiff(crs, hdg)) > 90) ||
        (minD < 3 && d > minD + 1)
      ) {
        i++;
        minD = Infinity;
        while (ci < cons.length && cons[ci].idx < i) {
          tgtAlt = cons[ci].alt;
          if (!vRate) vRate = tgtAlt < alt ? perf.descent : perf.climb;
          ci++;
        }
        if (i >= n) endStep = s;
      } else {
        hdg = (hdg + clamp(angDiff(crs, hdg), -omega * dt, omega * dt) + 360) % 360;
        if (ci < cons.length) {
          // start the level change so it ends at the constraint
          const c = cons[ci];
          let along = d;
          for (let k = i; k < c.idx; k++) along += leg[k];
          const secs = (along / Math.max(tas, 60)) * 3600,
            dAlt = c.alt - alt,
            nominal = dAlt < 0 ? perf.descent : perf.climb;
          if (Math.abs(dAlt) > 50 && (Math.abs(dAlt) / nominal) * 60 >= secs - 2 * dt) {
            tgtAlt = c.alt;
            vRate = clamp((Math.abs(dAlt) / Math.max(secs, 1)) * 60, nominal, nominal * 1.6);
          }
        }
      }
    } else {
      sinceEnd += dt;
      if (sinceEnd > (noRoute ? Math.max(afterEnd, 1200) : afterEnd)) break;
    }
    if (alt !== tgtAlt) {
      const step = ((vRate || perf.descent) / 60) * dt;
      alt += clamp(tgtAlt - alt, -step, step);
    }
    const q = destPoint(lat, lon, hdg, (tas * dt) / 3600);
    lat = q[0];
    lon = q[1];
  }
  return {
    t0: Math.round((ac.start || 0) * 60),
    dt,
    n: LAT.length,
    endStep: noRoute ? 0 : endStep,
    lat: Float32Array.from(LAT),
    lon: Float32Array.from(LON),
    alt: Float32Array.from(ALT),
    hdg: Float32Array.from(HDG),
    gs: Float32Array.from(GS),
    wp: Uint16Array.from(WP),
    cat: categoryOf(ac.type),
  };
}
// position of a track at scenario time t (seconds), or null when not flying
export function sample(tr: Track, t: number) {
  const x = (t - tr.t0) / tr.dt;
  if (x < 0 || x > tr.n - 1) return null;
  const k = Math.floor(x),
    f = x - k,
    k2 = Math.min(k + 1, tr.n - 1);
  return {
    lat: tr.lat![k] + (tr.lat![k2] - tr.lat![k]) * f,
    lon: tr.lon![k] + (tr.lon![k2] - tr.lon![k]) * f,
    alt: tr.alt![k] + (tr.alt![k2] - tr.alt![k]) * f,
    hdg: tr.hdg![k] + angDiff(tr.hdg![k2], tr.hdg![k]) * f,
    gs: tr.gs![k],
    wp: tr.wp![k],
    vs: ((tr.alt![k2] - tr.alt![k]) / tr.dt) * 60,
    offRoute: tr.endStep >= 0 && k >= tr.endStep,
  };
}
// last second counted as controlled traffic
export const onRouteEnd = (tr: Track) => tr.t0 + (tr.endStep >= 0 ? tr.endStep : tr.n - 1) * tr.dt;

export function probeConflicts(tracks: Track[], opts?: any) {
  opts = opts || {};
  const latSep = opts.latSep || 5,
    vertSep = opts.vertSep || 1000,
    step = 4;
  let T = 0;
  for (const tr of tracks) T = Math.max(T, tr.t0 + tr.n * tr.dt);
  const open = new Map<string, any>(),
    out: any[] = [];
  for (let t = 0; t <= T; t += step) {
    const act: number[][] = [];
    for (let a = 0; a < tracks.length; a++) {
      const tr = tracks[a];
      if (t < tr.t0 || t > onRouteEnd(tr)) continue;
      const k = Math.min(tr.n - 1, Math.round((t - tr.t0) / tr.dt));
      act.push([a, tr.lat![k], tr.lon![k], tr.alt![k]]);
    }
    for (let x = 0; x < act.length; x++)
      for (let y = x + 1; y < act.length; y++) {
        const A = act[x],
          B = act[y];
        if (Math.abs(A[3] - B[3]) >= vertSep || Math.abs(A[1] - B[1]) > 0.2) continue;
        const d = distNM(A[1], A[2], B[1], B[2]);
        if (d >= latSep) continue;
        const key = A[0] + "|" + B[0];
        let c = open.get(key);
        if (!c || t - c.t2 > 3 * step) {
          c = { a: A[0], b: B[0], t1: t, t2: t, minD: d, tMin: t, dAlt: Math.abs(A[3] - B[3]) };
          open.set(key, c);
          out.push(c);
        }
        c.t2 = t;
        if (d < c.minD) {
          c.minD = d;
          c.tMin = t;
          c.dAlt = Math.abs(A[3] - B[3]);
        }
      }
  }
  return out.sort((p, q) => p.t1 - q.t1);
}
export function loadSeries(tracks: Track[], T: number, bin?: number) {
  bin = bin || 60;
  const out = new Array(Math.max(1, Math.ceil(T / bin))).fill(0);
  for (const tr of tracks) {
    const a = Math.floor(tr.t0 / bin),
      b = Math.min(out.length - 1, Math.floor(onRouteEnd(tr) / bin));
    for (let k = Math.max(0, a); k <= b; k++) out[k]++;
  }
  return out;
}

// ---------- checks ----------
export function lint(scn: any, nav: Nav | null, routes: any[]) {
  const out: { level: string; idx: number; cs: string; msg: string }[] = [],
    add = (level: string, idx: number, msg: string) =>
      out.push({ level, idx, cs: idx >= 0 ? scn.aircraft[idx].callsign : "", msg });
  const seen = new Map<string, number>(),
    ctl = new Set(scn.controllers.map((c: any) => c.callsign.toUpperCase()));
  if (!scn.aircraft.length)
    add("error", -1, "No aircraft found. A block starts with a line such as @N:CALLSIGN:…");
  if (!scn.controllers.length) add("warn", -1, "No CONTROLLER line in the file.");
  scn.aircraft.forEach((a: any, i: number) => {
    const r = routes[i] || { pts: [], unresolved: [], dupes: [] };
    if (seen.has(a.callsign))
      add("error", i, `Callsign appears twice (lines ${seen.get(a.callsign)} and ${a.line}).`);
    else seen.set(a.callsign, a.line);
    if (!isFinite(a.lat) || !isFinite(a.lon)) {
      add("error", i, "Position line has no readable latitude and longitude.");
      return;
    }
    if (!a.hasFp) add("error", i, "No $FP line follows the position line.");
    if (a.f8 !== "0" || a.f10 !== "0")
      add(
        "warn",
        i,
        `Fields 8 and 10 of the position line should be 0 (found ${a.f8 || "empty"} and ${a.f10 || "empty"}).`,
      );
    const v = parseFloat(a.f9);
    if (!isFinite(v)) add("warn", i, "Heading field (9) is missing.");
    else if (v % 4 !== 0 || v > 4148)
      add(
        "error",
        i,
        `Heading field (9) is ${a.f9}, not a valid encoding (round(heading × 2.88) × 4). It may hold a speed.`,
      );
    if (/^0+$/.test(a.squawk))
      add("warn", i, "Squawk 0000 makes EuroScope show the target as a vehicle.");
    const eq = a.acftField.split("/"),
      ti = eq.indexOf(a.type),
      suf = ti >= 0 && ti < eq.length - 1 ? eq[eq.length - 1] : "";
    // Two forms are read: TYPE/L (one letter) and the ICAO form
    // TYPE/WTC-EQUIPMENT/SURVEILLANCE, where a W in the equipment is RVSM.
    if (suf.length > 1 && !/^[A-Z0-9]{2,4}\/[LMHJ]-[A-Z0-9]+\/[A-Z0-9]+$/.test(a.acftField))
      add(
        "warn",
        i,
        `Equipment suffix "${suf}" in ${a.acftField}: EuroScope reads one letter (B738/L) or the ICAO form (B738/M-SDE3FGHIJ1RWY/LB1).`,
      );
    if (!a.ppAll) add("info", i, "No PSEUDOPILOT:ALL line before this aircraft.");
    if (!a.pseudo) add("warn", i, "No INITIALPSEUDOPILOT line.");
    else if (ctl.size && !ctl.has(a.pseudo.toUpperCase()))
      add("info", i, `INITIALPSEUDOPILOT ${a.pseudo} is not one of the CONTROLLER lines.`);
    if (!a.routeTokens.length)
      add("error", i, "No simulated route: the aircraft will fly straight ahead.");
    if (!nav) return;
    for (const u of r.unresolved) add("error", i, `Route token ${u.name}: ${u.why}.`);
    for (const k of r.skipped || [])
      add("info", i, `Airway ${k.name} skipped (${k.why}); flown direct to the next fix.`);
    for (const d of r.dupes)
      add(
        "warn",
        i,
        `${d.name} has ${d.count} definitions up to ${d.spread} NM apart. EuroScope may pick another one.`,
      );
    if (r.pts.length) {
      const p0 = r.pts[0],
        d0 = distNM(a.lat, a.lon, p0.lat, p0.lon);
      for (let k = 0; k < Math.min(3, r.pts.length); k++) {
        const d = distNM(a.lat, a.lon, r.pts[k].lat, r.pts[k].lon);
        if (d < 1) {
          add(
            "error",
            i,
            `Spawns ${d.toFixed(1)} NM from ${r.pts[k].name}. Keep at least 1 NM or EuroScope may turn it north.`,
          );
          break;
        }
      }
      if (isFinite(a.hdg) && d0 >= 1) {
        const brg = bearing(a.lat, a.lon, p0.lat, p0.lon),
          off = Math.abs(angDiff(a.hdg, brg));
        if (off > 30)
          add(
            "warn",
            i,
            `Spawn heading ${Math.round(a.hdg)}° but ${p0.name} bears ${Math.round(brg)}° (${Math.round(off)}° off).`,
          );
      }
      if (d0 > 150)
        add(
          "warn",
          i,
          `First route point ${p0.name} is ${Math.round(d0)} NM from the spawn position.`,
        );
      for (let k = 0; k + 1 < r.pts.length; k++) {
        const d = distNM(r.pts[k].lat, r.pts[k].lon, r.pts[k + 1].lat, r.pts[k + 1].lon);
        if (d > 400)
          add(
            "warn",
            i,
            `Leg ${r.pts[k].name} to ${r.pts[k + 1].name} is ${Math.round(d)} NM long. Check for a wrong fix of the same name.`,
          );
      }
    }
    if (a.reqAlt && !r.pts.some((p: any) => p.name === a.reqAlt.fix))
      add("warn", i, `REQALT fix ${a.reqAlt.fix} is not on the simulated route.`);
    if (scn.airportAlt != null && scn.ils.length && isFinite(a.alt)) {
      const near = scn.ils.some((l: any) => distNM(a.lat, a.lon, l.lat, l.lon) < 8);
      if (near && a.alt < scn.airportAlt + 1000)
        add(
          "warn",
          i,
          `Spawns at ${Math.round(a.alt)} ft near the field (elevation ${Math.round(scn.airportAlt)} ft). EuroScope may treat it as on the ground.`,
        );
    }
  });
  return out;
}
