// REAL-DATA pass for the scenario preview engine — skipped unless
// SBX_SECTORS points at a EuroScope Sectors folder. Real sector files and
// scenarios never enter this public repository: they are read from paths
// outside it, and nothing is written.
//
//   SBX_SECTORS=~/sbx-data/LFXX/Sectors \
//   SBX_SECTOR_FILES=LFFF,LFBB \          (required when Sectors holds several .sct)
//   SBX_SCENARIOS=~/sbx-data/scenarios \
//   npx vitest run tests/sim-real.test.ts
import { describe, it, expect } from "vitest";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, relative } from "node:path";
import {
  parseSct,
  parseScenario,
  resolveRoute,
  simulate,
  probeConflicts,
  lint,
  distNM,
} from "../src/sim/engine";
import { navFromDeck } from "../src/sim/navFromDeck";
import { parseSectorFile } from "../src/parsers/sct";
import { parseESE } from "../src/parsers/ese";

const SECTORS = process.env.SBX_SECTORS || "";
const SCENARIOS = process.env.SBX_SCENARIOS || "";

// The sector files a session actually loads. With several in the folder the
// run must be told which — it never guesses.
function sectorNames(): string[] {
  const listed = (process.env.SBX_SECTOR_FILES || "")
    .split(",")
    .map((s) => s.trim().replace(/\.sct$/i, ""))
    .filter(Boolean);
  if (listed.length) return listed;
  const all = readdirSync(SECTORS).filter((f) => /\.sct$/i.test(f));
  if (all.length === 1) return [all[0].replace(/\.sct$/i, "")];
  throw new Error(
    `${SECTORS} holds ${all.length} .sct files (${all.join(", ")}): set SBX_SECTOR_FILES to the ones a session loads`,
  );
}
const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : /\.txt$/i.test(f) ? [p] : [];
  });

describe.skipIf(!SECTORS)("real data (SBX_SECTORS)", () => {
  it("parses the session's sector files with the app's own parsers and replays every scenario", () => {
    const waypoints: any[] = [],
      airports: any[] = [],
      runways: any[] = [],
      stars: any[] = [];
    const sectorRows: any[] = [];
    for (const name of sectorNames()) {
      const sctPath = join(SECTORS, `${name}.sct`),
        esePath = join(SECTORS, `${name}.ese`);
      const sct = readFileSync(sctPath, "latin1");
      const d = parseSectorFile(sct);
      waypoints.push(...d.waypoints);
      airports.push(...d.airports);
      runways.push(...d.runways);
      let nStars = 0;
      if (existsSync(esePath)) {
        const e = parseESE(readFileSync(esePath, "latin1"));
        stars.push(...e.stars);
        nStars = e.stars.length;
      }
      // What EuroScope sees but the deck's parser keeps only once: names with
      // several definitions more than 5 NM apart.
      const full = parseSct(sct);
      let far = 0;
      for (const list of full.fixes.values()) {
        let spread = 0;
        for (const p of list)
          for (const q of list) spread = Math.max(spread, distNM(p.lat, p.lon, q.lat, q.lon));
        if (spread > 5) far++;
      }
      sectorRows.push({
        file: name,
        fixes: d.waypoints.length,
        airports: d.airports.length,
        runways: d.runways.length,
        stars: nStars,
        "names >5 NM apart": far,
        airwaySegs: full.counts.airwaySeg,
      });
    }
    console.table(sectorRows);
    const nav = navFromDeck(waypoints, airports, runways, stars);
    expect(nav.fixes.size).toBeGreaterThan(0);

    if (!SCENARIOS) return;
    const rows: any[] = [],
      unresolved: any[] = [];
    for (const file of walk(SCENARIOS)) {
      const rel = relative(SCENARIOS, file) || basename(file);
      const scn = parseScenario(readFileSync(file, "latin1"));
      const routes = scn.aircraft.map((a: any) => resolveRoute(a, nav, scn));
      const tracks = scn.aircraft.map((a: any, i: number) => simulate(a, routes[i], { dt: 2 }));
      for (const a of scn.aircraft)
        expect(Number.isFinite(a.lat) && Number.isFinite(a.lon)).toBe(true);
      for (const tr of tracks) expect(tr.n).toBeGreaterThan(0);
      const conflicts = probeConflicts(tracks, {
        latSep: scn.ils.length ? 3 : 5,
        vertSep: 1000,
      });
      const issues = lint(scn, nav, routes);
      let T = 0;
      for (const tr of tracks) T = Math.max(T, tr.t0 + tr.n * tr.dt);
      routes.forEach((r: any, i: number) => {
        for (const u of r.unresolved)
          unresolved.push({
            file: rel,
            callsign: scn.aircraft[i].callsign,
            token: u.name,
            why: u.why,
          });
      });
      rows.push({
        file: rel,
        aircraft: scn.aircraft.length,
        resolved: routes.reduce((n: number, r: any) => n + r.pts.length, 0),
        unresolved: routes.reduce((n: number, r: any) => n + r.unresolved.length, 0),
        skipped: routes.reduce((n: number, r: any) => n + r.skipped.length, 0),
        errors: issues.filter((i: any) => i.level === "error").length,
        warnings: issues.filter((i: any) => i.level === "warn").length,
        "sep losses": conflicts.length,
        length: `${Math.floor(T / 60)}:${String(Math.round(T % 60)).padStart(2, "0")}`,
      });
    }
    console.table(rows);
    if (unresolved.length) console.table(unresolved);
  });
});
