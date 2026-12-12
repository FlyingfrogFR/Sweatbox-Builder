// _e2e_navdb.mjs — the navdata kept in IndexedDB (7.16.0), through the real
// deck and the real IndexedDB driver. Made-up sector data only.
// Run with the dev server on port 1430: node _e2e_navdb.mjs
import { chromium } from "playwright-core";
const URL = "http://localhost:1430/";
const browser = await chromium.launch({ executablePath: process.env.PW_CHROME || "/opt/pw-browsers/chromium" });
const ok = (m) => console.log("ok:", m);
const fail = (m) => { console.error("FAIL:", m); process.exitCode = 1; };
const check = (c, m) => (c ? ok(m) : fail(m));

// a sector file of n fixes (about 60 characters each once parsed)
const dms = (v, p, n) => { const a = Math.abs(v), d = Math.floor(a), m = Math.floor((a - d) * 60), s = ((a - d) * 60 - m) * 60; return `${v < 0 ? n : p}${String(d).padStart(3, "0")}.${String(m).padStart(2, "0")}.${s.toFixed(3).padStart(6, "0")}`; };
const sct = (n, tag = "F") => {
  const out = ["[INFO]", "T", "T", "0", "0", "0", "0", "0", "0", "[FIXES]"];
  for (let i = 0; i < n; i++) out.push(`${tag}${String(i).padStart(5, "0")} ${dms(46 + (i % 300) / 100, "N", "S")} ${dms(1 + Math.floor(i / 300) / 100, "E", "W")}`);
  out.push("[AIRPORT]", `LFX${tag} 000.000 ${dms(47, "N", "S")} ${dms(2, "E", "W")} D`);
  return out.join("\n") + "\n";
};
const ese = (tag = "P") => `[POSITIONS]\n${tag}_CTR:Paris Control:128.100:PC:A:LFFF:CTR:-:-:0100:0177:N048.00.00.000:E002.00.00.000\n`;
const file = (name, text) => ({ name, mimeType: "text/plain", buffer: Buffer.from(text) });

async function deck({ init, quota } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  if (init) await ctx.addInitScript(init);
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  if (quota) {
    // (before the app opens its database: an open connection keeps the quota it had)
    const cdp = await ctx.newCDPSession(page);
    await cdp.send("Storage.overrideQuotaForOrigin", { origin: URL.slice(0, -1), quotaSize: quota });
  }
  const go = async () => { await page.goto(URL, { waitUntil: "networkidle" }); await page.waitForTimeout(600); };
  await go();
  const tray = page.locator(".dk-tray.dk-open");
  const openNav = async () => {
    if (!(await tray.count())) await page.locator('button.dk-key:has-text("SETUP")').first().click();
    await tray.locator('.dk-latch:has-text("NAVDATA")').click();
    await page.waitForTimeout(250);
  };
  const card = (t) => tray.locator(`div.rounded-xl:has(> div span:text-is("${t}"))`).first();
  const load = async (t, files, answer) => {
    await card(t).locator("input[type=file]").setInputFiles(files);
    if (answer) {
      const ask = page.locator("[data-nav-ask]");
      await ask.waitFor({ timeout: 30000 });
      await ask.locator(`button:text-is("${answer}")`).click();
    }
    await page.waitForTimeout(600);
  };
  const counts = async () => Object.fromEntries(await tray.locator(".grid.grid-cols-4 > div").evaluateAll((els) => els.map((e) => [e.children[1].textContent, e.children[0].textContent])));
  // what the database holds (opened at its version: never creates an empty one)
  const db = () => page.evaluate(() => new Promise((res) => {
    const r = indexedDB.open("sweatbox-builder", 1);
    r.onsuccess = () => {
      const d = r.result, tx = d.transaction("kv", "readonly"), os = tx.objectStore("kv");
      const ks = os.getAllKeys(), vs = os.getAll();
      tx.oncomplete = () => { const o = {}; ks.result.forEach((k, i) => (o[k] = vs.result[i])); d.close(); res(o); };
    };
  }));
  const settled = () => page.evaluate(async () => { const s = await import("/src/state/storage.ts"); await s.storageSettled(); return s.navKeptApart(); });
  const dialog = page.locator("[data-storage-dialog]");
  const hold = async (loc) => { const b = await loc.boundingBox(); await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2); await page.mouse.down(); await page.waitForTimeout(1300); await page.mouse.up(); await page.waitForTimeout(500); };
  const clear = (t) => hold(card(t).locator('button:has-text("CLEAR")'));
  // a write localStorage refuses (more than its 5 million characters), through the app's storage
  const refuseLs = () => page.evaluate(async () => (await import("/src/state/storage.ts")).storage.set("sb:big", "y".repeat(6_000_000)));
  const cdp = quota ? await ctx.newCDPSession(page) : null;
  const setQuota = (q) => cdp.send("Storage.overrideQuotaForOrigin", { origin: URL.slice(0, -1), quotaSize: q });
  return { ctx, page, errors, go, openNav, load, counts, db, settled, dialog, hold, clear, refuseLs, setQuota, card, close: () => ctx.close() };
}
const files = (meta) => JSON.parse(meta || "{}");

// ---------- 1. navdata stored by 7.15.0 moves; a kind written to localStorage later replaces only that kind ----------
{
  const wpts = [{ name: "OKABO", lat: 48.1, lon: 2.1, type: "FIXES" }];
  const pos = [{ callsign: "P_CTR", freq: "128.100" }];
  const d = await deck({ init: `if (!sessionStorage.getItem("seeded")) { sessionStorage.setItem("seeded", "1");
    localStorage.setItem("sb:wpts", ${JSON.stringify(JSON.stringify(wpts))});
    localStorage.setItem("sb:pos", ${JSON.stringify(JSON.stringify(pos))});
    localStorage.setItem("sb:meta", ${JSON.stringify(JSON.stringify({ sctFiles: ["OLD.sct"], eseFiles: ["OLD.ese"] }))}); }` });
  check(await d.settled(), "IndexedDB opened");
  let s = await d.db();
  const ls = await d.page.evaluate(() => Object.keys(localStorage));
  check(s["sb:wpts"] === JSON.stringify(wpts) && s["sb:pos"] === JSON.stringify(pos) && !ls.includes("sb:wpts") && ls.includes("sb:navdb"), "7.15.0's navdata moved to IndexedDB; localStorage keeps only the marker");
  // an earlier version, gone back to, loads a sector file: localStorage holds the sector kind only
  await d.page.evaluate(() => { localStorage.setItem("sb:wpts", JSON.stringify([{ name: "NEWFX", lat: 1, lon: 1, type: "FIXES" }])); localStorage.setItem("sb:meta", JSON.stringify({ sctFiles: ["NEW.sct"] })); });
  await d.go(); await d.settled();
  s = await d.db();
  check(JSON.parse(s["sb:wpts"])[0].name === "NEWFX" && s["sb:pos"] === JSON.stringify(pos), "the sector kind found in localStorage replaces the sector data; the ESE data stays");
  check(JSON.stringify(files(s["sb:meta"])) === JSON.stringify({ sctFiles: ["NEW.sct"], eseFiles: ["OLD.ese"] }), `sb:meta: the sector fields are localStorage's, the ESE ones the database's (${s["sb:meta"]})`);
  await d.openNav();
  let c = await d.counts();
  check(c.WAYPOINTS === "1" && c.POSITIONS === "1" && (await d.card("ESE file (.ese)").locator("[data-nav-files]").textContent()).includes("OLD.ese"), `and the deck shows both at once: NEWFX, and OLD.ese's position (${JSON.stringify(c)})`);
  // that version clears the sector data (sctAt null, no lists): the CLEAR holds here too
  await d.page.evaluate(() => localStorage.setItem("sb:meta", JSON.stringify({ sctAt: null, sctFiles: [] })));
  await d.go(); await d.settled();
  s = await d.db();
  check(!("sb:wpts" in s) && s["sb:pos"] === JSON.stringify(pos) && files(s["sb:meta"]).eseFiles?.join() === "OLD.ese" && !files(s["sb:meta"]).sctFiles?.length, "a CLEAR made by that version takes the sector data out of the database; the ESE data stays");
  check(await d.page.evaluate(() => localStorage.getItem("sb:navdb")) === "1", "the mark stays while the database holds navdata lists");
  check(d.errors.length === 0, `no page errors (${d.errors.join("; ")})`);
  await d.close();
}

// ---------- 2. a real quota refusal: NAVDATA NOT STORED, REWIND left alone, nothing half stored ----------
{
  const d = await deck({ quota: 400 * 1024, init: `if (!localStorage.getItem("sb:snap:Keep")) localStorage.setItem("sb:snap:Keep", JSON.stringify([{ at: 1, label: "x", aircraft: [] }]));` });
  await d.settled();
  await d.openNav();
  await d.load("Sector file (.sct)", [file("SMALL.sct", sct(20, "S"))]);
  await d.settled();
  await d.load("Sector file (.sct)", [file("BIG.sct", sct(20000, "B"))], "REPLACE");
  await d.settled(); await d.page.waitForTimeout(300);
  check(await d.dialog.count() === 1 && (await d.dialog.getAttribute("data-storage-reason")) === "navdata", "a refused navdata write opens NAVDATA NOT STORED");
  const t = await d.dialog.textContent();
  check(t.includes("in use until the app closes") && t.includes("Scenarios are saved as usual") && t.includes("QuotaExceededError") && !t.includes("roughly 5 MB"), "it says what happened, nothing about localStorage's limit");
  check(await d.dialog.locator('button:has-text("FREE SPACE")').count() === 0 && await d.dialog.locator('button:has-text("TRY AGAIN")').count() === 1, "no FREE SPACE; TRY AGAIN");
  let s = await d.db();
  check(files(s["sb:meta"]).sctFiles?.join() === "SMALL.sct" && JSON.parse(s["sb:wpts"]).length === 20, "the database still holds SMALL.sct whole, with its sb:meta");
  const mem = await d.page.evaluate(async () => { const st = (await import("/src/state/storage.ts")).storage; return [st.get("sb:wpts")?.length, st.get("sb:meta")?.sctFiles?.join()]; });
  check(mem.join() === "20,SMALL.sct", `storage reads what the database holds (${mem})`);
  check((await d.counts()).WAYPOINTS === "20000", "the deck keeps BIG.sct in memory");
  await d.dialog.locator('button:has-text("TRY AGAIN")').click();
  await d.page.waitForTimeout(800);
  check((await d.dialog.textContent()).includes("Refused again"), "TRY AGAIN, still too big: refused again, said so");
  check(await d.page.evaluate(() => localStorage.getItem("sb:snap:Keep") !== null), "REWIND history untouched");
  await d.dialog.locator('button:has-text("LATER")').click();
  // a localStorage refusal on top: STORAGE FULL; FREE SPACE while the database still refuses
  await d.refuseLs(); await d.page.waitForTimeout(400);
  check((await d.dialog.getAttribute("data-storage-reason")) === "full", "a refused localStorage write: STORAGE FULL");
  await d.hold(d.dialog.locator('button:has-text("FREE SPACE")'));
  await d.settled(); await d.page.waitForTimeout(400);
  check((await d.dialog.getAttribute("data-storage-reason")) === "navdata", "FREE SPACE cannot store the navdata: NAVDATA NOT STORED is shown again");
  await d.dialog.locator('button:has-text("TRY AGAIN")').click(); await d.page.waitForTimeout(800);
  s = await d.db();
  check((await d.dialog.textContent()).includes("Refused again") && files(s["sb:meta"]).sctFiles?.join() === "SMALL.sct" && JSON.parse(s["sb:wpts"]).length === 20, "TRY AGAIN: refused again; the database's sb:meta still names SMALL.sct over its 20 fixes");
  // NAVDATA NOT STORED left open; the disk freed, a localStorage refusal on top, then FREE
  // SPACE: the navdata goes in, and NAVDATA NOT STORED has nothing left to say
  await d.page.evaluate(() => localStorage.setItem("sb:snap:Keep", JSON.stringify([{ at: 1, label: "x", aircraft: [] }])));
  await d.setQuota(200 * 1024 * 1024);
  await d.refuseLs(); await d.page.waitForTimeout(400);
  await d.hold(d.dialog.locator('button:has-text("FREE SPACE")'));
  await d.settled(); await d.page.waitForTimeout(400);
  s = await d.db();
  check(await d.dialog.count() === 0 && files(s["sb:meta"]).sctFiles?.join() === "BIG.sct" && JSON.parse(s["sb:wpts"]).length === 20000, "FREE SPACE with room: BIG.sct stored, no dialog left");
  await d.go(); await d.openNav();
  check((await d.counts()).WAYPOINTS === "20000", "after a restart: BIG.sct, as stored");
  check(d.errors.length === 0, `no page errors (${d.errors.join("; ")})`);
  await d.close();
}

// ---------- 3. a put that throws in the middle of a batch: nothing of it is stored ----------
{
  const d = await deck({ init: `(() => { const put = IDBObjectStore.prototype.put; const n = new WeakMap();
    IDBObjectStore.prototype.put = function (v, k) { const c = (n.get(this.transaction) || 0) + 1; n.set(this.transaction, c);
      if (window.__refuse && c === 2) throw new DOMException("refused", "DataError"); return put.call(this, v, k); }; })();` });
  await d.settled(); await d.openNav();
  await d.load("Sector file (.sct)", [file("A.sct", sct(10, "A"))]);
  await d.settled();
  const before = await d.db();
  await d.page.evaluate(() => (window.__refuse = true));
  await d.load("Sector file (.sct)", [file("B.sct", sct(30, "B"))], "REPLACE");
  await d.settled();
  const s = await d.db();
  check(JSON.stringify(s) === JSON.stringify(before) && files(s["sb:meta"]).sctFiles?.join() === "A.sct" && JSON.parse(s["sb:apts"])[0].name === "LFXA", "the batch is not half stored: the database is as it was, A.sct whole");
  check(await d.dialog.count() === 1, "and the refusal is said");
  await d.close();
}

// ---------- 4. the connection lost (WebKit: "Connection to Indexed Database server lost"): TRY AGAIN reopens ----------
{
  const d = await deck({ init: `(() => { const open = IDBFactory.prototype.open;
    IDBFactory.prototype.open = function (...a) {
      if (window.__failOpen > 0) { window.__failOpen--; throw new DOMException("backing store", "UnknownError"); }
      const r = open.apply(this, a); r.addEventListener("success", () => (window.__dbs = [...(window.__dbs || []), r.result])); return r; };
    // connections marked lost answer as WebKit's do: "Connection to Indexed Database server lost"
    const tx = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function (...a) { if (window.__lost && window.__lost.has(this)) throw new DOMException("Connection to Indexed Database server lost", "UnknownError"); return tx.apply(this, a); };
  })();`, quota: 1024 * 1024 * 1024 });
  await d.settled(); await d.openNav();
  await d.page.evaluate(() => window.__dbs.forEach((x) => x.close()));
  await d.load("Sector file (.sct)", [file("C.sct", sct(15, "C"))]);
  await d.settled(); await d.page.waitForTimeout(300);
  check(await d.dialog.count() === 1 && (await d.dialog.textContent()).includes("InvalidStateError"), "a write on a lost connection is refused and said");
  await d.dialog.locator('button:has-text("TRY AGAIN")').click();
  await d.page.waitForTimeout(800);
  check(await d.dialog.count() === 0, "TRY AGAIN opens a new connection and stores it");
  const s = await d.db();
  check(files(s["sb:meta"]).sctFiles?.join() === "C.sct" && JSON.parse(s["sb:wpts"]).length === 15, "C.sct is in the database");
  // UnknownError on the connection (WebKit's lost server): TRY AGAIN opens a new one
  await d.page.evaluate(() => (window.__lost = new Set(window.__dbs)));
  await d.load("Sector file (.sct)", [file("D.sct", sct(16, "D"))], "REPLACE");
  await d.settled(); await d.page.waitForTimeout(300);
  check((await d.dialog.textContent()).includes("UnknownError"), "a lost connection (UnknownError) is said");
  await d.dialog.locator('button:has-text("TRY AGAIN")').click(); await d.page.waitForTimeout(800);
  check(await d.dialog.count() === 0 && files((await d.db())["sb:meta"]).sctFiles?.join() === "D.sct", "TRY AGAIN on a new connection: D.sct stored");
  // a connection the webview closes (a close event): the next write opens a new one, nothing said
  await d.page.evaluate(() => (window.__lost = null));
  const cdp = await d.ctx.newCDPSession(d.page);
  await cdp.send("Storage.clearDataForOrigin", { origin: URL.slice(0, -1), storageTypes: "indexeddb" });
  await d.page.waitForTimeout(300);
  await d.load("Sector file (.sct)", [file("E.sct", sct(17, "E"))], "REPLACE");
  await d.settled(); await d.page.waitForTimeout(300);
  check(await d.dialog.count() === 0 && files((await d.db())["sb:meta"]).sctFiles?.join() === "E.sct", "after the webview closed the connection: E.sct stored on a new one, no dialog");
  // an open that fails once: the next TRY AGAIN opens again
  await d.page.evaluate(() => { window.__dbs.forEach((x) => x.close()); window.__failOpen = 1; });
  await d.load("Sector file (.sct)", [file("C.sct", sct(15, "C"))], "REPLACE");
  await d.settled(); await d.page.waitForTimeout(300);
  await d.dialog.locator('button:has-text("TRY AGAIN")').click(); await d.page.waitForTimeout(800);
  if (await d.dialog.count()) { await d.dialog.locator('button:has-text("TRY AGAIN")').click(); await d.page.waitForTimeout(800); }
  check(await d.dialog.count() === 0 && files((await d.db())["sb:meta"]).sctFiles?.join() === "C.sct", "an open that failed once is tried anew: C.sct stored");
  await d.go(); await d.openNav();
  check((await d.counts()).WAYPOINTS === "15", "and back after a restart");
  // ---------- 5. a start where the database does not open: NAVDATA NOT READ ----------
  const bundle = { kind: "sweatbox-navdata", exportedAt: "2020-01-01T00:00:00Z", waypoints: [{ name: "OLDJS", lat: 1, lon: 1, type: "FIXES" }], airports: [], runways: [], navMeta: {} };
  await d.page.route("**/navdata.json", (r) => r.fulfill({ json: bundle }));
  await d.page.evaluate(() => sessionStorage.setItem("broken", "1"));
  await d.ctx.addInitScript(() => { if (sessionStorage.getItem("broken")) IDBFactory.prototype.open = function () { throw new DOMException("backing store", "UnknownError"); }; });
  await d.go();
  check(await d.dialog.count() === 1 && (await d.dialog.getAttribute("data-storage-reason")) === "unread" && (await d.dialog.textContent()).includes("so NAVDATA shows none"), "a start that cannot open the database says the stored navdata was not read, and that NAVDATA shows none");
  check(await d.page.evaluate(() => localStorage.getItem("sb:wpts")) === null, "nothing written to localStorage on its own — not even the navdata.json beside the app");
  // (navdata.json beside the app is imported at any start that holds no navdata: not part of what follows)
  await d.page.unroute("**/navdata.json");
  await d.dialog.locator('button:has-text("RELOAD")').click(); await d.page.waitForTimeout(1200);
  check((await d.dialog.getAttribute("data-storage-reason")) === "unread", "RELOAD while the database still does not open: said again");
  await d.dialog.locator('button:has-text("LATER")').click();
  // a sector file loaded at such a start (it goes to localStorage), then another such start
  await d.openNav();
  await d.load("Sector file (.sct)", [file("L.sct", sct(5, "L"))]);
  await d.go();
  check((await d.dialog.textContent()).includes("What NAVDATA shows was loaded at a start like this one"), "next such start: what NAVDATA shows is said to come from a start like this one");
  await d.dialog.locator('button:has-text("LATER")').click();
  await d.openNav();
  await d.clear("Sector file (.sct)");
  // the database opens again: the CLEAR made meanwhile holds, C.sct does not come back
  await d.page.evaluate(() => sessionStorage.removeItem("broken"));
  await d.go(); await d.settled(); await d.openNav();
  const s5 = await d.db();
  check(await d.dialog.count() === 0 && (await d.counts()).WAYPOINTS === "0" && !("sb:wpts" in s5), "read again: the sector data cleared at the unread start stays cleared");
  check(await d.page.evaluate(() => localStorage.getItem("sb:navdb")) === null, "no navdata lists left in the database: no mark");
  await d.close();
}

// ---------- 5b. a profile that never stored navdata: an unread start says nothing ----------
{
  const d = await deck();
  await d.settled();
  check(await d.page.evaluate(() => localStorage.getItem("sb:navdb")) === null, "an empty database is not marked");
  await d.page.evaluate(() => sessionStorage.setItem("broken", "1"));
  await d.ctx.addInitScript(() => { if (sessionStorage.getItem("broken")) IDBFactory.prototype.open = function () { throw new DOMException("backing store", "UnknownError"); }; });
  await d.go();
  check(await d.dialog.count() === 0, "a start that cannot open an empty database says nothing");
  await d.close();
}

// ---------- 6. a webview without IndexedDB, navdata never moved: localStorage, nothing said ----------
{
  const d = await deck({ init: () => Object.defineProperty(window, "indexedDB", { value: undefined, configurable: true }) });
  check(await d.settled() === false && await d.dialog.count() === 0, "no IndexedDB: localStorage, no dialog");
  await d.openNav();
  await d.load("Sector file (.sct)", [file("L.sct", sct(5, "L"))]);
  check(await d.page.evaluate(() => JSON.parse(localStorage.getItem("sb:wpts") || "[]").length) === 5, "stored in localStorage");
  await d.close();
}

await browser.close();
console.log(process.exitCode ? "NAVDB E2E FAILED" : "NAVDB E2E PASSED");
