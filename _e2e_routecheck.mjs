// Pool route check e2e (7.13.0): the IFPS-style CHECK column, the PROBLEMS
// filter, the edit row's live findings and COPY FPL, and the ROUTE PROBLEMS
// question before flagged flights reach the board — from ADD TO BOARD and
// from RUN RULES. Driven through the real deck.
import { chromium } from "playwright-core";
const browser = await chromium.launch({ executablePath: process.env.PW_CHROME || "/opt/pw-browsers/chromium" });
const ctx = await browser.newContext({ viewport: { width: 1500, height: 940 }, permissions: ["clipboard-read", "clipboard-write"] });
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
const ok = (m) => console.log("ok:", m);
const fail = (m) => { console.error("FAIL:", m); process.exitCode = 1; };
const check = (c, m) => (c ? ok(m) : fail(m));

// Home FIR LFBB: the square 43–46N, 2W–2E (sector ordinals → geometry coverage).
const sq = [[43, -2, 46, -2, 0, 999999, 0], [46, -2, 46, 2, 0, 999999, 0], [46, 2, 43, 2, 0, 999999, 0], [43, 2, 43, -2, 0, 999999, 0]];
const WPTS = [
  { name: "OKIPA", lat: 44, lon: 0, type: "FIXES" },
  { name: "BALAN", lat: 45, lon: 0, type: "FIXES" },
  { name: "TOU", lat: 43.6, lon: 1.4, type: "VOR" },
];
const APTS = [{ name: "LFBD", lat: 44.83, lon: -0.7, type: "AIRPORT" }, { name: "LFBO", lat: 43.63, lon: 1.37, type: "AIRPORT" }];
const E = (id, cs, extra = {}) => ({ id, addedAt: 1, source: "vatsim", callsign: cs, type: "A320", origin: "LFBD", dest: "LFBO", route: "OKIPA DCT TOU", cruiseFL: 350, squawk: "1000", ...extra });
const POOL = [
  E("p1", "AFR100"),
  E("p2", "AFR200", { route: "OKIPA DCT BALOM DCT TOU" }), // × unknown point inside LFBB
  E("p3", "AFR300", { cruiseFL: 355 }), // ! level
  E("p4", "AFR400", { flightRules: "V", route: "VFR" }), // not judged
  E("p5", "AFR500", { route: "OKIPA DCT DCT TOU" }), // × syntax
];
const RULE = { id: "r1", name: "LFBO arrivals", mode: "C1", isDeparture: false, poolSource: true, poolDep: "", poolArr: "LFBO", spawnWaypoint: "TOU", spawnMode: "waypoint", entryDirection: "", appendStar: false, rwyInUse: "", fpRouteTemplate: "", fpRouteTemplates: [], simRouteTemplate: "", joinFiledRoute: false, rate: 8, duration: 30, timingMode: "regular", startOffset: 0, runway: "", originPool: "", homeIcao: "LFBO", destPool: "", typePool: "A320", typeCategories: [], callsignPattern: "AFR###", randomCallsign: false, heavy: false, seq: 1, cruiseAlt: 35000, spawnAlt: 33000, spawnAltMode: "fixed", gsMode: "wtc", speedType: "ias", assignedSpeed: 280, squawk: "1000", squawkMode: "fixed", squawkOptions: ["1000"], reqAltWpt: "", reqAltVal: "", schedulingMode: "rate", nmSeparation: 10, excludeNonRouting: false, climbOuts: false };
const SC = { name: "LFBO check", holdings: [], aircraft: [], rules: [RULE], groundConfig: null, ils: [], controllers: [], airportAlt: 0, boundaryFir: "LFBB" };
await page.addInitScript(
  `if (!localStorage.getItem('sb:list')) {
     localStorage.setItem('sb:list', ${JSON.stringify(JSON.stringify(["LFBO check"]))});
     localStorage.setItem('sb:sc:LFBO check', ${JSON.stringify(JSON.stringify(SC))});
     localStorage.setItem('sb:slotmeta', ${JSON.stringify(JSON.stringify({ active: "LFBO check", meta: {} }))});
     localStorage.setItem('sb:wpts', ${JSON.stringify(JSON.stringify(WPTS))});
     localStorage.setItem('sb:apts', ${JSON.stringify(JSON.stringify(APTS))});
     localStorage.setItem('sb:firbounds', ${JSON.stringify(JSON.stringify({ LFBB: sq }))});
     localStorage.setItem('sb:stars', '[]');
     localStorage.setItem('sb:meta', ${JSON.stringify(JSON.stringify({ sctAt: 1, eseAt: 1 }))});
     localStorage.setItem('sb:pool', ${JSON.stringify(JSON.stringify(POOL))});
   }`,
);
await page.goto("http://localhost:1430/", { waitUntil: "networkidle" });
await page.waitForTimeout(700);
const toasts = async () => (await page.locator(".dk-toast").allTextContents()).join(" | ");
const openPool = async () => {
  await page.click('button[title^="Real flight plans"]');
  await page.waitForTimeout(500);
};
const tray = page.locator(".dk-tray.dk-open");
const rows = () => tray.locator("table tbody tr[data-rowid]");
const row = (cs) => rows().filter({ has: page.locator(`td:nth-child(2):text-is("${cs}")`) });
const chipOf = async (cs) => {
  const td = row(cs).locator("td[data-check]");
  const chip = td.locator("[data-check-chip]");
  return { status: await td.getAttribute("data-check"), text: (await chip.count()) ? (await chip.innerText()).trim() : "", title: await td.getAttribute("title") };
};
const board = async () => page.evaluate(() => JSON.parse(localStorage.getItem("sb:sc:LFBO check") || "{}").aircraft || []);

// ---------- the CHECK column ----------
await openPool();
check((await tray.locator("thead th").count()) === 10, "no new column: the check chip leads the ROUTE cell, so the table is no wider");
let c = await chipOf("AFR100");
check(c.status === "ok" && c.text === "✓" && c.title.includes("✓ 2 points checked"), `a clean plan is ✓ (${c.text})`);
c = await chipOf("AFR200");
check(c.status === "err" && c.text === "× 1" && c.title.includes("BALOM is not in your navdata"), `an unknown fix inside the home FIR is × with the reason on hover (${c.text})`);
check(c.title.includes("not a Eurocontrol validation"), "the hover text says what kind of check it is");
c = await chipOf("AFR300");
check(c.status === "warn" && c.text === "! 1" && c.title.includes("FL355"), `a cruise level not ending in 0 is a warning (${c.text})`);
check((await chipOf("AFR400")).text === "VFR", "a VFR plan is not judged");
check((await chipOf("AFR500")).status === "err", "DCT DCT is an error");

// ---------- PROBLEMS filter ----------
const probs = tray.locator('.dk-latch:has-text("PROBLEMS")');
check((await probs.innerText()).includes("PROBLEMS 3"), `PROBLEMS counts × and ! (${await probs.innerText()})`);
await probs.click();
await page.waitForTimeout(250);
check((await rows().count()) === 3, "PROBLEMS shows only the three flagged flights");
await tray.locator('.dk-key:has-text("CLEAR FILTERS")').click();
await page.waitForTimeout(250);
check((await rows().count()) === 5 && !(await probs.getAttribute("class")).includes("dk-on"), "CLEAR FILTERS switches PROBLEMS off too");

// ---------- the edit row: live findings, a fix, COPY FPL ----------
await row("AFR200").dblclick();
await page.waitForTimeout(300);
const edit = tray.locator("tr[data-pool-edit]");
check((await edit.locator("[data-pool-check]").innerText()).includes("× BALOM is not in your navdata"), "the open row lists the finding under the route");
await edit.locator("textarea").fill("OKIPA DCT BALAN DCT TOU");
await page.waitForTimeout(250);
check((await edit.locator("[data-pool-check]").innerText()).includes("✓ Route check passed — 3 points"), "fixing the route clears it live");
await edit.locator('.dk-key:has-text("COPY FPL")').click();
await page.waitForTimeout(300);
const clip = await page.evaluate(() => navigator.clipboard.readText());
check(clip.startsWith("(FPL-AFR200-IS\n-A320/M-") && clip.includes("-N0450F350 OKIPA DCT BALAN DCT TOU\n-LFBO") && /DOF\/\d{6}\)$/.test(clip), `COPY FPL puts an ICAO FPL of the draft on the clipboard`);
check((await toasts()).includes("FPL copied") && (await toasts()).includes("IFPUV"), "and the toast says where to paste it");
await edit.locator('.dk-key:has-text("SAVE")').click();
await page.waitForTimeout(300);
check((await chipOf("AFR200")).status === "ok", "after SAVE the row is ✓");
check((await probs.innerText()).includes("PROBLEMS 2"), "and PROBLEMS drops to 2");

// ---------- ADD TO BOARD asks about × flights ----------
await row("AFR100").click();
await row("AFR500").click();
await tray.locator('.dk-key:has-text("ADD 2 TO BOARD")').click();
await page.waitForTimeout(300);
let dlg = page.locator('[data-route-ask="board"]');
check((await dlg.count()) === 1 && (await dlg.innerText()).includes("1 of the 2 flights have a route problem") && (await dlg.innerText()).includes("AFR500"), "ADD TO BOARD with a × flight asks first, naming it");
check((await dlg.innerText()).includes("DCT DCT"), "and shows its first error");
// While it asks, the deck behind it is not operable: Tab stays inside, and the
// Ctrl/Cmd shortcuts (new slot, switch slot) wait.
for (let k = 0; k < 4; k++) await page.keyboard.press("Tab");
check(await page.evaluate(() => !!document.activeElement?.closest("[data-route-ask]")), "Tab stays inside the dialog");
const slotsBefore = await page.evaluate(() => localStorage.getItem("sb:list"));
await page.keyboard.press("Control+n");
await page.waitForTimeout(300);
check((await page.evaluate(() => localStorage.getItem("sb:list"))) === slotsBefore && (await dlg.count()) === 1, "Ctrl+N waits while the question is open");
await page.keyboard.press("Escape");
await page.waitForTimeout(250);
check((await dlg.count()) === 0 && (await tray.locator('.dk-key:has-text("ADD 2 TO BOARD")').count()) === 1, "Escape cancels and keeps the selection");
check(await page.evaluate(() => /ADD 2 TO BOARD/.test(document.activeElement?.textContent || "")), "focus goes back to ADD TO BOARD");
check((await board()).length === 0, "nothing reached the board");
await tray.locator('.dk-key:has-text("ADD 2 TO BOARD")').click();
await page.waitForTimeout(300);
await page.locator('[data-route-ask] .dk-key:has-text("SKIP 1")').click();
await page.waitForTimeout(2600); // the slot autosave
let b = await board();
check(b.map((a) => a.callsign).join(",") === "AFR100", `SKIP adds only the clean flight (${b.map((a) => a.callsign)})`);
check((await toasts()).includes("1 with route problems skipped"), "and says how many were skipped");

await openPool();
await row("AFR500").click();
await tray.locator('.dk-key:has-text("ADD 1 TO BOARD")').click();
await page.waitForTimeout(300);
dlg = page.locator('[data-route-ask="board"]');
check(await dlg.locator('.dk-key:has-text("SKIP 1")').isDisabled(), "when every flight is flagged, SKIP is dead");
await dlg.locator('.dk-key:has-text("USE ANYWAY")').click();
await page.waitForTimeout(2600);
b = await board();
check(b.map((a) => a.callsign).sort().join(",") === "AFR100,AFR500", `USE ANYWAY adds it as it is (${b.map((a) => a.callsign)})`);

// ---------- RUN RULES asks about × flights the rules drew ----------
await page.click('button:has-text("BUILD TFC")');
await page.waitForTimeout(400);
await page.click('.dk-tray.dk-open .dk-latch:has-text("C1")');
await page.waitForTimeout(300);
await page.click('.dk-tray.dk-open .dk-key:has-text("RUN RULES")');
await page.waitForTimeout(600);
dlg = page.locator('[data-route-ask="rules"]');
check((await dlg.count()) === 1 && (await dlg.innerText()).includes("Your rules drew 1 flight whose route has a problem") && (await dlg.innerText()).includes("AFR500"), "RUN RULES asks before using a drawn × flight");
await page.keyboard.press("Escape");
await page.waitForTimeout(300);
check((await page.locator("[data-route-ask]").count()) === 0, "CANCEL leaves the board as it was");
await page.click('.dk-tray.dk-open .dk-key:has-text("RUN RULES")');
await page.waitForTimeout(600);
await page.locator('[data-route-ask] .dk-key:has-text("SKIP 1")').click();
await page.waitForTimeout(2600);
// AFR100/AFR500 are already on the board (ADD TO BOARD above), so the rule's
// own copies take an A suffix; AFR400's plan never names TOU, so a waypoint
// rule can never place it — both exactly as before this release.
let gen = (await board()).filter((a) => a.ruleId === "r1").map((a) => a.callsign).sort();
check(gen.join(",") === "AFR100A,AFR200,AFR300", `SKIP regenerates without it (${gen})`);
check((await toasts()).includes("1 flight with route problems skipped"), "and says so");
await page.click('button:has-text("BUILD TFC")');
await page.waitForTimeout(400);
await page.click('.dk-tray.dk-open .dk-key:has-text("RUN RULES")');
await page.waitForTimeout(600);
await page.locator('[data-route-ask] .dk-key:has-text("USE ANYWAY")').click();
await page.waitForTimeout(2600);
gen = (await board()).filter((a) => a.ruleId === "r1").map((a) => a.callsign).sort();
check(gen.join(",") === "AFR100A,AFR200,AFR300,AFR500A", `USE ANYWAY draws exactly what the rules always drew (${gen})`);

console.log("page errors:", errors);
if (errors.length) fail("page errors present");
await browser.close();
