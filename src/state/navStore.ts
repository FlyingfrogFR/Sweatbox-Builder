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
// holds, and told to storage.onFailure as the navdata store's (navStore =
// true): the deck keeps what it loaded in memory and opens NAVDATA NOT STORED,
// whose TRY AGAIN writes it again. Where IndexedDB cannot be opened, navdata
// stays in localStorage as before (storage.ts initStorage).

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
  /** after the start and each commit: the keys the database now holds */
  onStored: (keys: string[]) => void = () => {},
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
          onStored([...disk.keys()]);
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
    /** Read what the database holds. Navdata found in localStorage (written
     *  by a version before this one, by one gone back to since, or in a start
     *  where the database did not open) is newer: `merge` says what the
     *  navdata becomes from the database's and localStorage's (by default
     *  localStorage's, whole); that is stored, and localStorage's copy goes.
     *  Rejects when the database cannot be read or written.
     *  `wanted` false (the caller gave up waiting): localStorage is left as it is. */
    async init(
      legacy?: LegacyStore | null,
      wanted: () => boolean = () => true,
      merge: (stored: Map<string, string>, old: Map<string, string>) => Map<string, string> = (
        _,
        old,
      ) => old,
    ) {
      const loaded = await driver.loadAll();
      const stored = new Map([...loaded].filter(([k]) => navKeys.has(k)));
      const oldKeys = (legacy?.keys() || []).filter((k) => navKeys.has(k));
      if (oldKeys.length) {
        if (!wanted()) throw new Error("given up");
        const old = new Map<string, string>();
        for (const k of oldKeys) {
          const v = legacy!.getItem(k);
          if (v !== null) old.set(k, v);
        }
        const next = merge(stored, old);
        const puts = [...next].filter(([k, v]) => navKeys.has(k) && stored.get(k) !== v);
        const dels = [...stored.keys()].filter((k) => !next.has(k));
        await driver.commit(puts, dels);
        if (!wanted()) throw new Error("given up");
        stored.clear();
        for (const [k, v] of next) if (navKeys.has(k)) stored.set(k, v);
        for (const k of oldKeys) {
          try {
            legacy!.removeItem(k);
          } catch {}
        }
      }
      for (const [k, v] of stored) {
        cache.set(k, v);
        disk.set(k, v);
      }
      onStored([...disk.keys()]);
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
  // (any failed open — a refused request, or one that throws — is tried anew next time)
  const open = () =>
    (opened ??= new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open(name, 1);
      r.onupgradeneeded = () => {
        if (!r.result.objectStoreNames.contains(store)) r.result.createObjectStore(store);
      };
      r.onsuccess = () => {
        const db = r.result;
        // A connection the webview closes (WebKit: "Connection to Indexed
        // Database server lost") is opened again by the next read or write.
        db.onclose = () => (opened = null);
        db.onversionchange = () => {
          db.close();
          opened = null;
        };
        resolve(db);
      };
      r.onerror = () => {
        opened = null;
        reject(r.error);
      };
      r.onblocked = () => {
        opened = null;
        reject(new Error("IndexedDB is blocked"));
      };
    }).catch((e) => {
      opened = null;
      throw e;
    }));
  /** A refusal that says the connection is gone: the next attempt opens a new one. */
  const lost = (e: any) => {
    if (e?.name === "InvalidStateError" || e?.name === "UnknownError") opened = null;
    throw e;
  };
  return {
    async loadAll() {
      const db = await open();
      return new Promise<Map<string, string>>((resolve, reject) => {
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
      }).catch(lost);
    },
    async commit(puts, dels) {
      const db = await open();
      return new Promise<void>((resolve, reject) => {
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
      }).catch(lost);
    },
  };
}
