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
  return { ctx, page, errors, go, openNav, load, counts, db, settled, dialog, close: () => ctx.close() };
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
  await d.go(); await d.openNav();
  check((await d.counts()).WAYPOINTS === "20", "after a restart: SMALL.sct, as stored");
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
  const d = await deck({ init: `(() => { const open = IDBFactory.prototype.open; IDBFactory.prototype.open = function (...a) { const r = open.apply(this, a); r.addEventListener("success", () => (window.__dbs = [...(window.__dbs || []), r.result])); return r; }; })();` });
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
  await d.go(); await d.openNav();
  check((await d.counts()).WAYPOINTS === "15", "and back after a restart");
  // ---------- 5. a start where the database does not open: NAVDATA NOT READ ----------
  await d.page.evaluate(() => sessionStorage.setItem("broken", "1"));
  await d.ctx.addInitScript(() => { if (sessionStorage.getItem("broken")) IDBFactory.prototype.open = function () { throw new DOMException("backing store", "UnknownError"); }; });
  await d.go();
  check(await d.dialog.count() === 1 && (await d.dialog.getAttribute("data-storage-reason")) === "unread" && (await d.dialog.textContent()).includes("could not be read this time"), "a start that cannot open the database says the stored navdata was not read");
  check(await d.page.evaluate(() => localStorage.getItem("sb:wpts")) === null, "nothing written to localStorage on its own");
  await d.page.evaluate(() => sessionStorage.removeItem("broken"));
  await d.dialog.locator('button:has-text("RELOAD")').click();
  await d.page.waitForTimeout(1200);
  await d.openNav();
  check(await d.dialog.count() === 0 && (await d.counts()).WAYPOINTS === "15", "RELOAD: read again, C.sct back");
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
