// storage.ts — localStorage wrapper, KEYS, and the usePersist hook.
// Copied VERBATIM from the rc3 shell. localStorage works as-is in the Tauri
// webview, so persistence (settings, saved scenarios) is unchanged.
//
// Since 7.16.0 the navdata (the sector and ESE lists and sb:meta) is kept in
// IndexedDB, apart from localStorage's five million characters (navStore.ts).
// The calls below are the same for every key; initStorage, awaited before the
// deck starts, decides where the navdata keys go.

import { useEffect } from "react";
import { createNavStore, idbDriver, type KvDriver, type NavStore } from "./navStore";

// A write can fail — localStorage has a hard quota (about 5 million
// characters in Chromium-based webviews) and setItem throws when it is full.
// For years that failure was swallowed here and the app carried on as if it
// had saved: a slot created while storage was full was listed but never
// written, and clicking it later did nothing. set() still returns false, but
// it now also tells whoever subscribed, so the shell can say so.
// The navdata and pool keys, named here (above their use in storageUsage);
// the public KEYS object below carries the same strings.
const KEYS_NAV = {
  waypoints: "sb:wpts",
  airports: "sb:apts",
  positions: "sb:pos",
  runways: "sb:rwy",
  stars: "sb:stars",
  copx: "sb:copx",
  firBounds: "sb:firbounds",
  gates: "sb:gates",
  navMeta: "sb:meta",
  pool: "sb:pool",
  perf: "sb:perf",
};

/** A refused write: the key, the error, and whether it was the navdata store
 *  (IndexedDB) that refused — not localStorage, whose quota and advice differ. */
type FailureListener = (key: string, error: unknown, navStore?: boolean) => void;
const failureListeners = new Set<FailureListener>();
const failed = (k: string, e: unknown, navStore = false) => {
  for (const cb of failureListeners) {
    try {
      cb(k, e, navStore);
    } catch {}
  }
};

/** The navdata store, once initStorage has opened IndexedDB; null = navdata in localStorage. */
let nav: NavStore | null = null;
const apart = (k: string) => nav !== null && NAVDATA_KEYS.has(k);

export const storage = {
  get(k: string) {
    try {
      const v = apart(k) ? nav!.get(k) : localStorage.getItem(k);
      return v ? JSON.parse(v) : null;
    } catch {
      return null;
    }
  },
  /** The stored string itself (null when absent) — for telling "missing" from "unreadable". */
  raw(k: string): string | null {
    try {
      return apart(k) ? nav!.get(k) : localStorage.getItem(k);
    } catch {
      return null;
    }
  },
  /** Navdata kept apart is written behind (navStore): true here, and a
   *  refusal by the database is told to onFailure as it comes. */
  set(k: string, v: any) {
    if (apart(k)) {
      nav!.set(k, String(JSON.stringify(v)));
      return true;
    }
    try {
      localStorage.setItem(k, JSON.stringify(v));
      return true;
    } catch (e) {
      failed(k, e);
      return false;
    }
  },
  del(k: string) {
    if (apart(k)) return nav!.del(k);
    try {
      localStorage.removeItem(k);
    } catch {}
  },
  /** Put back exactly what raw() gave — the string itself, parsed or not. */
  restore(k: string, raw: string | null) {
    if (apart(k)) {
      raw === null ? nav!.del(k) : nav!.set(k, raw);
      return true;
    }
    try {
      if (raw === null) localStorage.removeItem(k);
      else localStorage.setItem(k, raw);
      return true;
    } catch {
      return false;
    }
  },
  /** Be told when a write fails. Returns the unsubscribe. */
  onFailure(cb: FailureListener) {
    failureListeners.add(cb);
    return () => {
      failureListeners.delete(cb);
    };
  },
  /** Every key currently stored (the app's own and anything else on the
   *  origin), the navdata kept apart included. */
  keys(): string[] {
    const out: string[] = [];
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k !== null && !apart(k)) out.push(k);
      }
    } catch {}
    return nav ? [...out, ...nav.keys()] : out;
  },
};

/** While the database holds navdata lists (a localStorage key: a start that
 *  cannot open the database knows there is navdata it could not read). */
const NAV_DB_MARK = "sb:navdb";
/** This start fell back to localStorage while the database held navdata lists. */
let unread = false;

const SCT_LISTS = ["sb:wpts", "sb:apts", "sb:rwy"];
const ESE_LISTS = ["sb:pos", "sb:stars", "sb:copx", "sb:firbounds", "sb:gates"];
const LIST_KEYS = new Set([...SCT_LISTS, ...ESE_LISTS]);
/** Per kind: its lists, its sb:meta fields (the first one is when it was loaded). */
const KIND_META: [string[], string[]][] = [
  [SCT_LISTS, ["sctAt", "sctFiles", "sctParts", "sctEnd"]],
  [ESE_LISTS, ["eseAt", "eseFiles", "eseParts", "eseEnd", "eseGen"]],
];
const parsed = (raw: string | undefined) => {
  try {
    const v = raw ? JSON.parse(raw) : null;
    return v && typeof v === "object" && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
};
/** What the navdata becomes when localStorage holds some at the start: kind by
 *  kind. A kind whose lists localStorage holds, or that it says was cleared
 *  (every CLEAR since 7.14 writes sctAt / eseAt null), is localStorage's: its
 *  lists and the sb:meta fields that speak of them. A kind it does not hold
 *  stays the database's — a sector file loaded where the database was not
 *  read (or by an earlier version) does not take the ESE data with it. */
export function mergeNavKinds(stored: Map<string, string>, old: Map<string, string>) {
  const next = new Map(stored);
  const now = parsed(old.get(KEYS_NAV.navMeta));
  const held = KIND_META.filter(
    ([lists, fields]) => lists.some((k) => old.has(k)) || now[fields[0]] === null,
  );
  for (const [lists] of held)
    for (const k of lists) {
      const v = old.get(k);
      v === undefined ? next.delete(k) : next.set(k, v);
    }
  if (old.has(KEYS_NAV.navMeta) || held.length) {
    const was = parsed(stored.get(KEYS_NAV.navMeta));
    const kindFields = new Set(KIND_META.flatMap(([, f]) => f));
    const meta: any = { ...was };
    // (fields of no kind: localStorage's, the newer)
    for (const f of Object.keys(now)) if (!kindFields.has(f)) meta[f] = now[f];
    for (const [, fields] of held)
      for (const f of fields) {
        if (f in now) meta[f] = now[f];
        else delete meta[f];
      }
    if (Object.keys(meta).length || stored.has(KEYS_NAV.navMeta) || old.has(KEYS_NAV.navMeta))
      next.set(KEYS_NAV.navMeta, JSON.stringify(meta));
  }
  return next;
}

/** Open the navdata store before the deck reads anything: IndexedDB when the
 *  webview has it (navdata written to localStorage by an earlier version
 *  moves there, kind by kind), localStorage otherwise or when it does not
 *  answer in time. Never rejects. `driver` is for the tests. */
export async function initStorage(opts: { driver?: KvDriver; timeoutMs?: number } = {}) {
  if (nav) return;
  const fellBack = () => {
    try {
      unread = localStorage.getItem(NAV_DB_MARK) !== null;
    } catch {}
  };
  /** the mark follows what the database holds: navdata lists, or none */
  const mark = (keys: string[]) => {
    try {
      if (keys.some((k) => LIST_KEYS.has(k))) localStorage.setItem(NAV_DB_MARK, "1");
      else localStorage.removeItem(NAV_DB_MARK);
    } catch {}
  };
  if (!opts.driver && typeof indexedDB === "undefined") return fellBack();
  try {
    const store = createNavStore(
      opts.driver || idbDriver(),
      NAVDATA_KEYS,
      (k, e) => failed(k, e, true),
      undefined,
      mark,
    );
    let legacy: any = null;
    try {
      legacy = {
        keys: () => storage.keys(),
        getItem: (k: string) => localStorage.getItem(k),
        removeItem: (k: string) => localStorage.removeItem(k),
      };
    } catch {}
    // (a database that answers after the wait leaves localStorage alone: the
    // deck is reading navdata from there by then)
    let gaveUp = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        store.init(legacy, () => !gaveUp, mergeNavKinds),
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            gaveUp = true;
            reject(new Error("IndexedDB did not answer"));
          }, opts.timeoutMs ?? 5000);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
    nav = store;
    unread = false;
    // (asked, not required: the webview may then keep it under disk pressure)
    try {
      (navigator as any)?.storage?.persist?.().catch?.(() => {});
    } catch {}
  } catch (e) {
    console.warn("navdata stays in localStorage:", e);
    fellBack();
  }
}

/** This start could not read the navdata kept in IndexedDB (it fell back to
 *  localStorage after navdata had moved): the deck says so. */
export const navUnread = () => unread;

/** Is the navdata kept apart from localStorage's quota (IndexedDB)? */
export const navKeptApart = () => nav !== null;

/** Resolves once every navdata write so far has been stored or refused. */
export const storageSettled = (): Promise<void> => (nav ? nav.idle() : Promise.resolve());

/** For the tests: back to navdata in localStorage. */
export function resetStorageBackend() {
  nav = null;
  unread = false;
}

/** Was this refusal the quota (storage FULL), as opposed to storage being unavailable? */
export function isQuotaError(e: unknown): boolean {
  const err = e as any;
  const name = String(err?.name || "");
  const code = Number(err?.code);
  return (
    name === "QuotaExceededError" ||
    name === "NS_ERROR_DOM_QUOTA_REACHED" ||
    code === 22 ||
    code === 1014
  );
}

/** What the app's storage holds, in characters (what the quota counts), by what it is for.
 *  Navdata kept apart (navKeptApart) is counted in `navdata`, not in `total`. */
export type StorageUsage = {
  total: number;
  navdata: number;
  navApart: boolean;
  scenarios: number;
  snapshots: number;
  pool: number;
  perf: number; // the aircraft performance table (SETUP → NAVDATA)
  other: number;
  slots: number; // number of saved scenarios
  snapshotKeys: number; // slots that have a REWIND ring
};

const NAVDATA_KEYS = new Set([
  KEYS_NAV.waypoints,
  KEYS_NAV.airports,
  KEYS_NAV.positions,
  KEYS_NAV.runways,
  KEYS_NAV.stars,
  KEYS_NAV.copx,
  KEYS_NAV.firBounds,
  KEYS_NAV.gates,
  KEYS_NAV.navMeta,
]);

export function storageUsage(): StorageUsage {
  const u: StorageUsage = {
    total: 0,
    navdata: 0,
    navApart: nav !== null,
    scenarios: 0,
    snapshots: 0,
    pool: 0,
    perf: 0,
    other: 0,
    slots: 0,
    snapshotKeys: 0,
  };
  for (const k of storage.keys()) {
    const n = (storage.raw(k) || "").length + k.length;
    if (apart(k)) {
      u.navdata += n;
      continue;
    }
    u.total += n;
    if (k.startsWith("sb:sc:")) {
      u.scenarios += n;
      u.slots++;
    } else if (k.startsWith("sb:snap:")) {
      u.snapshots += n;
      u.snapshotKeys++;
    } else if (NAVDATA_KEYS.has(k)) u.navdata += n;
    else if (k === KEYS_NAV.pool) u.pool += n;
    else if (k === KEYS_NAV.perf) u.perf += n;
    else u.other += n;
  }
  return u;
}

export const KEYS = {
  waypoints: "sb:wpts",
  airports: "sb:apts",
  positions: "sb:pos",
  runways: "sb:rwy",
  stars: "sb:stars",
  copx: "sb:copx",
  firBounds: "sb:firbounds",
  gates: "sb:gates",
  navMeta: "sb:meta",
  current: "sb:cur",
  list: "sb:list",
  sbUser: "sb:sbuser",
  pool: "sb:pool",
  navAirac: "sb:navairac",
  poolAirac: "sb:poolairac",
  rampAgent: "sb:rampagent",
  rampConfig: "sb:rampconfig",
  exportPrefs: "sb:export",
  // Version the user chose to skip in the update dialog, and the personal
  // access token used to publish shared pools. The token is the one value in
  // here that is a credential: keep it under its own key so a diagnostics dump
  // can exclude it by name.
  updateSkip: "sb:updateskip",
  ghToken: "sb:ghtoken",
  poolShare: "sb:poolshare",
  // PREVIEW's MAPS menu: per map unit, the maps switched on or off against
  // their default (7.15.0).
  previewMaps: "sb:previewmaps",
  // EuroScope's AircraftPerformance.txt, parsed (perf.ts): { at, name, table }
  // (7.15.0). Not navdata: navdata.json does not carry it and a navdata load
  // or CLEAR leaves it alone.
  perf: "sb:perf",
  // Set while IndexedDB holds navdata lists (7.16.0; initStorage).
  navDb: "sb:navdb",
};

// Persist a value to localStorage and (optionally) mirror to a side effect.
export function usePersist(value: any, key: string, loaded: boolean, mirror?: (v: any) => void) {
  useEffect(() => {
    if (!loaded) return;
    if (value === undefined || value === null) {
      storage.del(key);
    } else {
      storage.set(key, value);
    }
    if (mirror) mirror(value);
  }, [value, loaded]);
}
