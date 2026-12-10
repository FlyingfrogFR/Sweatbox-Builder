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
  distNM,
} from "../src/sim/engine";
import { navFromDeck } from "../src/sim/navFromDeck";
import { checks, splitUnresolved } from "../src/sim/checks";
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

// The deck holds ONE .sct and ONE .ese at a time, so each listed pair is run
// on its own — exactly what the PREVIEW tray sees with that pair loaded.
function loadPair(name: string) {
  const sct = readFileSync(join(SECTORS, `${name}.sct`), "latin1");
  const d = parseSectorFile(sct);
  const esePath = join(SECTORS, `${name}.ese`);
  const stars = existsSync(esePath) ? parseESE(readFileSync(esePath, "latin1")).stars : [];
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
  return {
    nav: navFromDeck(d.waypoints, d.airports, d.runways, stars),
    row: {
      file: name,
      fixes: d.waypoints.length,
      airports: d.airports.length,
      runways: d.runways.length,
      stars: stars.length,
      "names >5 NM apart": far,
      airwaySegs: full.counts.airwaySeg,
    },
  };
}
const GROUP = /^[NKM]\d{3,4}[FASM]\d{3,4}$/;

describe.skipIf(!SECTORS)("real data (SBX_SECTORS)", () => {
  it("parses each session's sector pair with the app's own parsers and replays every scenario", () => {
    const pairs = sectorNames().map((name) => ({ name, ...loadPair(name) }));
    console.table(pairs.map((p) => p.row));
    for (const p of pairs) expect(p.nav.fixes.size).toBeGreaterThan(0);
    if (!SCENARIOS) return;

    const rows: any[] = [],
      unresolved: any[] = [],
      broken: any[] = [];
    const files = walk(SCENARIOS);
    for (const pair of pairs)
      for (const file of files) {
        const rel = relative(SCENARIOS, file) || basename(file);
        const scn = parseScenario(readFileSync(file, "latin1"));
        const routes = scn.aircraft.map((a: any) => resolveRoute(a, pair.nav, scn));
        const tracks = scn.aircraft.map((a: any, i: number) =>
          Number.isFinite(a.lat) && Number.isFinite(a.lon)
            ? simulate(a, routes[i], { dt: 2 })
            : { t0: 0, dt: 2, n: 0, endStep: -1 },
        );
        // Collected, not asserted one by one: one bad line must not hide the
        // tables the report needs.
        scn.aircraft.forEach((a: any, i: number) => {
          if (!Number.isFinite(a.lat) || !Number.isFinite(a.lon))
            broken.push({ sector: pair.name, file: rel, callsign: a.callsign, why: "no position" });
          else if (!tracks[i].n)
            broken.push({ sector: pair.name, file: rel, callsign: a.callsign, why: "no samples" });
        });
        const flying = tracks.filter((t: any) => t.n);
        const conflicts = probeConflicts(flying, { latSep: scn.ils.length ? 3 : 5, vertSep: 1000 });
        // What the tray lists: lint, with each route's tail beyond the sector
        // file grouped into one note (src/sim/checks.ts).
        const issues = checks(scn, pair.nav, routes);
        let T = 0;
        for (const tr of flying) T = Math.max(T, tr.t0 + tr.n * tr.dt);
        // Tokens, not points: a STAR expands to several points from one token.
        let tokens = 0,
          dropped = 0,
          nBeyond = 0;
        scn.aircraft.forEach((a: any) => {
          const toks = a.routeTokens.filter((t: any) => !GROUP.test(t.name));
          tokens += toks.length;
          toks.forEach((t: any, k: number) => {
            if (
              !pair.nav.fixes.has(t.name) &&
              pair.nav.airports.has(t.name) &&
              k !== toks.length - 1
            )
              dropped++; // an airport that is not the last token is ignored
          });
        });
        const nUnres = routes.reduce((n: number, r: any) => n + r.unresolved.length, 0),
          nSkip = routes.reduce((n: number, r: any) => n + r.skipped.length, 0);
        routes.forEach((r: any, i: number) => {
          const { tail } = splitUnresolved(scn.aircraft[i], r, pair.nav);
          const beyond = r.pts.length ? new Set(tail) : new Set();
          nBeyond += beyond.size;
          for (const u of r.unresolved)
            unresolved.push({
              sector: pair.name,
              file: rel,
              callsign: scn.aircraft[i].callsign,
              token: u.name,
              where: beyond.has(u) ? "beyond the file" : "ON THE ROUTE",
              why: u.why,
            });
        });
        rows.push({
          sector: pair.name,
          file: rel,
          aircraft: scn.aircraft.length,
          resolved: tokens - nUnres - nSkip - dropped,
          unresolved: nUnres,
          "of which beyond the file": nBeyond,
          skipped: nSkip,
          points: routes.reduce((n: number, r: any) => n + r.pts.length, 0),
          errors: issues.filter((i: any) => i.level === "error").length,
          warnings: issues.filter((i: any) => i.level === "warn").length,
          "sep losses": conflicts.length,
          length: `${Math.floor(T / 60)}:${String(Math.round(T % 60)).padStart(2, "0")}`,
        });
      }
    console.table(rows);
    if (unresolved.length) console.table(unresolved);
    if (broken.length) console.table(broken);
    expect(broken, JSON.stringify(broken)).toEqual([]);
  });
});
