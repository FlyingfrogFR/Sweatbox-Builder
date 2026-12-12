// navStore — the navdata kept apart from localStorage's quota (7.16.0).
// Port-only: an in-memory driver stands for IndexedDB (whose real driver the
// browser tests run), and a small fake localStorage for the webview's.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createNavStore, type KvDriver } from "../src/state/navStore";
import {
  storage,
  storageUsage,
  initStorage,
  navKeptApart,
  storageSettled,
  resetStorageBackend,
  KEYS,
} from "../src/state/storage";

const NAV = new Set(["sb:wpts", "sb:pos", "sb:meta"]);

/** A driver that keeps strings and logs its commits; `refuse` makes the next commit fail. */
function memDriver(init: Record<string, string> = {}) {
  const m = new Map(Object.entries(init));
  const d = {
    m,
    commits: [] as { puts: [string, string][]; dels: string[] }[],
    refuse: null as null | Error,
    hang: false,
    async loadAll() {
      if (d.hang) await new Promise(() => {});
      return new Map(m);
    },
    async commit(puts: [string, string][], dels: string[]) {
      d.commits.push({ puts, dels });
      if (d.refuse) {
        const e = d.refuse;
        d.refuse = null;
        throw e;
      }
      for (const [k, v] of puts) m.set(k, v);
      for (const k of dels) m.delete(k);
    },
  };
  return d satisfies KvDriver;
}

function fakeStorage(quotaChars = 1e9) {
  const m = new Map<string, string>();
  const used = () => [...m.entries()].reduce((n, [k, v]) => n + k.length + v.length, 0);
  return {
    m,
    getItem: (k: string) => (m.has(k) ? m.get(k)! : null),
    setItem: (k: string, v: string) => {
      const next =
        used() - (m.has(k) ? k.length + m.get(k)!.length : 0) + k.length + String(v).length;
      if (next > quotaChars) {
        const e: any = new Error("QuotaExceededError");
        e.name = "QuotaExceededError";
        throw e;
      }
      m.set(k, String(v));
    },
    removeItem: (k: string) => void m.delete(k),
    key: (i: number) => [...m.keys()][i] ?? null,
    get length() {
      return m.size;
    },
  };
}
const legacyOf = (ls: ReturnType<typeof fakeStorage>) => ({
  keys: () => [...ls.m.keys()],
  getItem: ls.getItem,
  removeItem: ls.removeItem,
});
const quota = () => {
  const e: any = new Error("full");
  e.name = "QuotaExceededError";
  return e;
};

describe("createNavStore", () => {
  it("reads the database's navdata keys, and only those", async () => {
    const d = memDriver({ "sb:wpts": "[1]", "sb:meta": "{}", "other:key": "x" });
    const s = createNavStore(d, NAV, () => {});
    await s.init();
    expect([s.get("sb:wpts"), s.get("sb:meta"), s.get("sb:pos"), s.get("other:key")]).toEqual([
      "[1]",
      "{}",
      null,
      null,
    ]);
    expect(s.keys().sort()).toEqual(["sb:meta", "sb:wpts"]);
  });
  it("what one task writes goes in one commit, and reads see it at once", async () => {
    const d = memDriver({ "sb:pos": "[0]" });
    const s = createNavStore(d, NAV, () => {});
    await s.init();
    s.set("sb:wpts", "[1,2]");
    s.set("sb:meta", '{"a":1}');
    s.del("sb:pos");
    expect([s.get("sb:wpts"), s.get("sb:pos")]).toEqual(["[1,2]", null]);
    expect(d.commits).toHaveLength(0); // (behind: not yet)
    await s.idle();
    expect(d.commits).toEqual([
      {
        puts: [
          ["sb:wpts", "[1,2]"],
          ["sb:meta", '{"a":1}'],
        ],
        dels: ["sb:pos"],
      },
    ]);
    expect(Object.fromEntries(d.m)).toEqual({ "sb:wpts": "[1,2]", "sb:meta": '{"a":1}' });
    // the same key written twice in a task: the last one
    s.set("sb:wpts", "[3]");
    s.set("sb:wpts", "[4]");
    await s.idle();
    expect(d.commits.at(-1)).toEqual({ puts: [["sb:wpts", "[4]"]], dels: [] });
  });
  it("a refused commit: what the app reads goes back to what the database holds, and each key is told", async () => {
    const d = memDriver({ "sb:wpts": "[old]", "sb:meta": '"old"' });
    const told: [string, string][] = [];
    const s = createNavStore(d, NAV, (k, e: any) => told.push([k, e.name]));
    await s.init();
    d.refuse = quota();
    s.set("sb:wpts", "[new]");
    s.set("sb:pos", "[new]");
    s.del("sb:meta");
    await s.idle();
    expect([s.get("sb:wpts"), s.get("sb:pos"), s.get("sb:meta")]).toEqual(["[old]", null, '"old"']);
    expect(told.sort()).toEqual([
      ["sb:meta", "QuotaExceededError"],
      ["sb:pos", "QuotaExceededError"],
      ["sb:wpts", "QuotaExceededError"],
    ]);
    expect(Object.fromEntries(d.m)).toEqual({ "sb:wpts": "[old]", "sb:meta": '"old"' });
    // a key written again after the refused batch was sent keeps its newer value
    d.refuse = quota();
    s.set("sb:wpts", "[a]");
    await Promise.resolve(); // (the batch is on its way)
    s.set("sb:wpts", "[b]");
    await s.idle();
    expect(s.get("sb:wpts")).toBe("[b]");
    expect(d.m.get("sb:wpts")).toBe("[b]");
  });
  it("navdata in localStorage is the navdata: it replaces the database's and leaves localStorage", async () => {
    const d = memDriver({ "sb:wpts": "[idb]", "sb:pos": "[idb]" });
    const ls = fakeStorage();
    ls.setItem("sb:wpts", "[ls]");
    ls.setItem("sb:meta", '"ls"');
    ls.setItem("sb:list", '["A"]');
    const s = createNavStore(d, NAV, () => {});
    await s.init(legacyOf(ls));
    // (sb:pos was not in localStorage: the navdata there had none — it goes)
    expect(Object.fromEntries(d.m)).toEqual({ "sb:wpts": "[ls]", "sb:meta": '"ls"' });
    expect([s.get("sb:wpts"), s.get("sb:meta"), s.get("sb:pos")]).toEqual(["[ls]", '"ls"', null]);
    expect([...ls.m.keys()]).toEqual(["sb:list"]);
  });
  it("a move the database refuses, or one given up on, leaves localStorage as it was", async () => {
    for (const how of ["refused", "given up"]) {
      const d = memDriver({ "sb:wpts": "[idb]" });
      const ls = fakeStorage();
      ls.setItem("sb:wpts", "[ls]");
      if (how === "refused") d.refuse = quota();
      const s = createNavStore(d, NAV, () => {});
      let wanted = true;
      const done = s.init(legacyOf(ls), () => wanted);
      if (how === "given up") wanted = false;
      await expect(done).rejects.toBeTruthy();
      expect(ls.getItem("sb:wpts")).toBe("[ls]");
    }
  });
});

describe("storage.ts with the navdata kept apart", () => {
  let ls: ReturnType<typeof fakeStorage>;
  beforeEach(() => {
    ls = fakeStorage(20_000);
    (globalThis as any).localStorage = ls;
    resetStorageBackend();
  });
  afterEach(() => resetStorageBackend());

  it("without IndexedDB (and no driver) the navdata stays in localStorage", async () => {
    await initStorage();
    expect(navKeptApart()).toBe(false);
    storage.set(KEYS.waypoints, [{ name: "OKABO" }]);
    expect(ls.getItem(KEYS.waypoints)).toBe('[{"name":"OKABO"}]');
    expect(storageUsage().navApart).toBe(false);
  });
  it("navdata keys go to the store, the rest to localStorage; the quota no longer counts the navdata", async () => {
    const d = memDriver();
    ls.setItem(KEYS.list, '["A"]');
    await initStorage({ driver: d });
    expect(navKeptApart()).toBe(true);
    const big = Array.from({ length: 3000 }, (_, i) => ({ name: "FIX" + i, lat: 48, lon: 2 }));
    // more than the fake localStorage's 20,000 characters, all the same
    expect(storage.set(KEYS.waypoints, big)).toBe(true);
    expect(storage.set(KEYS.navMeta, { sctFiles: ["a.sct"] })).toBe(true);
    expect(storage.set(KEYS.pool, [{ callsign: "AFR1" }])).toBe(true);
    expect(ls.getItem(KEYS.waypoints)).toBeNull();
    expect(ls.getItem(KEYS.pool)).toBe('[{"callsign":"AFR1"}]');
    expect(storage.get(KEYS.waypoints)).toEqual(big);
    expect(storage.raw(KEYS.navMeta)).toBe('{"sctFiles":["a.sct"]}');
    await storageSettled();
    expect(JSON.parse(d.m.get(KEYS.waypoints)!)).toEqual(big);
    expect(storage.keys().sort()).toEqual(
      [KEYS.list, KEYS.navMeta, KEYS.pool, KEYS.waypoints].sort(),
    );
    const u = storageUsage();
    expect(u.navApart).toBe(true);
    expect(u.navdata).toBe(
      JSON.stringify(big).length + KEYS.waypoints.length + 22 + KEYS.navMeta.length,
    );
    expect(u.total).toBe(
      ls.m.size ? [...ls.m].reduce((n, [k, v]) => n + k.length + v.length, 0) : 0,
    );
    // restore and del reach the store too
    storage.restore(KEYS.navMeta, null);
    storage.del(KEYS.waypoints);
    await storageSettled();
    expect([d.m.has(KEYS.navMeta), d.m.has(KEYS.waypoints)]).toEqual([false, false]);
  });
  it("navdata stored by an earlier version moves out of localStorage at the start", async () => {
    ls.setItem(KEYS.waypoints, '[{"name":"OKABO"}]');
    ls.setItem(KEYS.navMeta, '{"sctFiles":["LFFF.sct"]}');
    ls.setItem(KEYS.list, '["A"]');
    const d = memDriver();
    await initStorage({ driver: d });
    expect(storage.get(KEYS.waypoints)).toEqual([{ name: "OKABO" }]);
    expect(storage.get(KEYS.navMeta)).toEqual({ sctFiles: ["LFFF.sct"] });
    expect([...ls.m.keys()]).toEqual([KEYS.list]);
    expect(d.m.get(KEYS.waypoints)).toBe('[{"name":"OKABO"}]');
  });
  it("a refusal by the database is told to onFailure, as a refused localStorage write is", async () => {
    const d = memDriver();
    await initStorage({ driver: d });
    const told: string[] = [];
    const off = storage.onFailure((k) => told.push(k));
    d.refuse = quota();
    expect(storage.set(KEYS.positions, [1])).toBe(true);
    await storageSettled();
    off();
    expect(told).toEqual([KEYS.positions]);
    expect(storage.get(KEYS.positions)).toBeNull();
  });
  it("a database that does not answer in time: localStorage, left as it was", async () => {
    ls.setItem(KEYS.waypoints, "[1]");
    const d = memDriver();
    d.hang = true;
    await initStorage({ driver: d, timeoutMs: 20 });
    expect(navKeptApart()).toBe(false);
    expect(storage.get(KEYS.waypoints)).toEqual([1]);
  });
});
