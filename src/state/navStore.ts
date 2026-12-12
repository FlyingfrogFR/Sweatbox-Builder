// navStore.ts — the navdata, kept apart from localStorage (7.16.0).
//
// localStorage holds about five million characters in the webviews the app
// runs in, and merged sector packages take most of it: LFXXN and LFRR
// together are 3.2 million once parsed. The navdata lists and sb:meta live in
// IndexedDB instead, whose room is a share of the disk. The rest of the app
// keeps its synchronous storage.get / set (storage.ts): this store holds the
// navdata keys in memory, read once before the deck starts, and writes them
// behind — every write of one task in a single transaction, so what is
// written together (storeTogether) is stored whole or not at all.
//
// A batch the database refuses is put back, in memory, to what the database
// holds, and reported as a refused localStorage write is (storage.onFailure):
// the deck keeps what it loaded in memory, says so, and FREE SPACE writes it
// again. Where IndexedDB cannot be opened, navdata stays in localStorage as
// before (storage.ts initStorage).

/** Where the strings are kept. A commit is one transaction: all or nothing. */
export interface KvDriver {
  loadAll(): Promise<Map<string, string>>;
  commit(puts: [string, string][], dels: string[]): Promise<void>;
}

/** What the store needs of localStorage, to take over navdata written there. */
export interface LegacyStore {
  keys(): string[];
  getItem(k: string): string | null;
  removeItem(k: string): void;
}

export type NavStore = ReturnType<typeof createNavStore>;

export function createNavStore(
  driver: KvDriver,
  navKeys: ReadonlySet<string>,
  onFail: (key: string, error: unknown) => void,
  schedule: (f: () => void) => void = queueMicrotask,
) {
  /** What the app reads: the database, plus the writes on their way to it. */
  const cache = new Map<string, string>();
  /** What the database holds, as far as the commits have told. */
  const disk = new Map<string, string>();
  /** The latest write of each key: a refused batch only puts back keys nothing wrote since. */
  const seq = new Map<string, number>();
  let n = 0;
  let pending = new Map<string, { v: string | null; s: number }>();
  let scheduled = false;
  let chain: Promise<void> = Promise.resolve();

  const flush = () => {
    scheduled = false;
    const batch = pending;
    pending = new Map();
    if (!batch.size) return;
    const puts: [string, string][] = [];
    const dels: string[] = [];
    for (const [k, w] of batch) w.v === null ? dels.push(k) : puts.push([k, w.v]);
    chain = chain
      .then(() => driver.commit(puts, dels))
      .then(
        () => {
          for (const [k, w] of batch) w.v === null ? disk.delete(k) : disk.set(k, w.v);
        },
        (e) => {
          for (const [k, w] of batch) {
            if (seq.get(k) === w.s) {
              const d = disk.get(k);
              d === undefined ? cache.delete(k) : cache.set(k, d);
            }
          }
          for (const k of batch.keys()) {
            try {
              onFail(k, e);
            } catch {}
          }
        },
      );
  };
  const write = (k: string, v: string | null) => {
    v === null ? cache.delete(k) : cache.set(k, v);
    seq.set(k, ++n);
    pending.set(k, { v, s: n });
    if (!scheduled) {
      scheduled = true;
      schedule(flush);
    }
  };

  return {
    /** Read what the database holds; navdata found in localStorage (written
     *  by a version before this one, or since by one going back to it) is
     *  the navdata: it replaces the database's and leaves localStorage once
     *  stored. Rejects when the database cannot be read or written.
     *  `wanted` false (the caller gave up waiting): localStorage is left as it is. */
    async init(legacy?: LegacyStore | null, wanted: () => boolean = () => true) {
      const stored = await driver.loadAll();
      const old = (legacy?.keys() || []).filter((k) => navKeys.has(k));
      if (old.length) {
        if (!wanted()) throw new Error("given up");
        const puts: [string, string][] = [];
        for (const k of old) {
          const v = legacy!.getItem(k);
          if (v !== null) puts.push([k, v]);
        }
        const dels = [...stored.keys()].filter((k) => navKeys.has(k) && !old.includes(k));
        await driver.commit(puts, dels);
        if (!wanted()) throw new Error("given up");
        stored.clear();
        for (const [k, v] of puts) stored.set(k, v);
        for (const k of old) {
          try {
            legacy!.removeItem(k);
          } catch {}
        }
      }
      for (const [k, v] of stored)
        if (navKeys.has(k)) {
          cache.set(k, v);
          disk.set(k, v);
        }
    },
    get: (k: string): string | null => cache.get(k) ?? null,
    set: (k: string, raw: string) => write(k, raw),
    del: (k: string) => write(k, null),
    keys: (): string[] => [...cache.keys()],
    /** Resolves once every write made so far has been committed or refused. */
    async idle(): Promise<void> {
      if (scheduled) flush();
      await chain;
    },
  };
}

/** The IndexedDB driver: one database, one store of strings by key. */
export function idbDriver(name = "sweatbox-builder", store = "kv"): KvDriver {
  let opened: Promise<IDBDatabase> | null = null;
  const open = () =>
    (opened ??= new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open(name, 1);
      r.onupgradeneeded = () => {
        if (!r.result.objectStoreNames.contains(store)) r.result.createObjectStore(store);
      };
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
      r.onblocked = () => reject(new Error("IndexedDB is blocked"));
    }));
  return {
    async loadAll() {
      const db = await open();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(store, "readonly");
        const os = tx.objectStore(store);
        const ks = os.getAllKeys();
        const vs = os.getAll();
        tx.oncomplete = () => {
          const out = new Map<string, string>();
          (ks.result as IDBValidKey[]).forEach((k, i) => {
            const v = (vs.result as unknown[])[i];
            if (typeof v === "string") out.set(String(k), v);
          });
          resolve(out);
        };
        tx.onerror = tx.onabort = () => reject(tx.error || new Error("IndexedDB read failed"));
      });
    },
    async commit(puts, dels) {
      const db = await open();
      return new Promise((resolve, reject) => {
        // (strict: on disk before it says so — a navdata write is rare and large)
        const tx = db.transaction(store, "readwrite", { durability: "strict" });
        tx.oncomplete = () => resolve();
        tx.onerror = tx.onabort = () => reject(tx.error || new Error("IndexedDB write aborted"));
        try {
          const os = tx.objectStore(store);
          for (const [k, v] of puts) os.put(v, k);
          for (const k of dels) os.delete(k);
        } catch (e) {
          // (a put that throws must not leave the ones before it to be committed)
          try {
            tx.abort();
          } catch {}
          reject(e);
        }
      });
    },
  };
}
