// DeckApp.tsx — the FLIGHTDECK shell. One screen, four fixed zones, zero
// navigation: Slot Rail (left) · Traffic Board (center) · Output Pane (right)
// · Command Dock (bottom). Heavier editors slide in as trays over the board;
// the per-aircraft editor is a drawer over the output pane; Esc always lands
// back on the deck. All data plumbing (navdata, pool, caches, persistence,
// disk auto-load) is carried over from the classic App shell unchanged — the
// generation core in src/core is consumed as-is.
import { useState, useEffect, useRef, useMemo, useCallback, useDeferredValue } from "react";
import { ThemeToggle } from "../ui/ThemeToggle";
import { useTheme } from "../state/theme";
import {
  storage,
  KEYS,
  usePersist,
  storageUsage,
  isQuotaError,
  navKeptApart,
  navUnread,
  storageSettled,
  type StorageUsage,
} from "../state/storage";
import { defaultScenario } from "../core/model";
import {
  addToPool,
  poolToAc,
  updatePoolEntry,
  duplicatePoolEntries,
  stripDctFromPool,
} from "../core/pool";
import { setStars } from "../core/stars";
import { setRampConfig } from "../core/ramp";
import { generateSweatbox } from "../core/generateSweatbox";
import { iasVariationOf, perfCover as perfCoverOf, type PerfTable } from "../core/perf";
import { generateFromRule, claimKey } from "../core/generateFromRule";
import { buildExportName, saveTextFile } from "../io/fileSave";
import { sortByStart } from "../state/aircraft";
import * as slots from "../state/slots";
import {
  deriveExportSettings,
  initPseudoPilotFor,
  nameIsReady,
  seedFromName,
} from "../core/exportSettings";
import { UpdateDialog } from "./UpdateDialog";
import { StorageDialog, type StorageReason } from "./StorageDialog";
import { RouteCheckDialog, type RouteAsk } from "./RouteCheckDialog";
import { NavLoadDialog, type NavAsk } from "./NavLoadDialog";
import { storedChars, ESE_GEN, metaFor, sctLengths, eseLengths } from "../state/navMerge";
import { buildRouteCheckCtx, checkPoolEntry, routeError } from "../core/routeCheck";
import { checkForUpdate, installUpdate, skipVersion, type UpdateInfo } from "../net/updater";
import type { ExportSettings } from "../core/exportSettings";

import { SlotRail } from "./SlotRail";
import { TrafficBoard } from "./TrafficBoard";
import { OutputPane } from "./OutputPane";
import { CommandDock } from "./CommandDock";
import { AircraftDrawer } from "./AircraftDrawer";
import { RewindStrip } from "./RewindStrip";
import { Toasts, useToasts } from "./Toasts";
import { SetupTray } from "./trays/SetupTray";
import { FplnPoolTray } from "./trays/FplnPoolTray";
import { BuildTray } from "./trays/BuildTray";
import { PreviewTray } from "./trays/PreviewTray";
import { mapsChoice } from "../sim/cofrance";

// Registers S1/S2 into the plugin registry (side-effect import kept for the
// GROUND tray, which renders the registered S1 panel).

export type TrayId = "setup" | "pool" | "build" | "preview" | null;

const SCT_KEYS = [KEYS.waypoints, KEYS.airports, KEYS.runways];
const ESE_KEYS = [KEYS.positions, KEYS.stars, KEYS.copx, KEYS.firBounds, KEYS.gates];
const NAV_KEYS = new Set([...SCT_KEYS, ...ESE_KEYS, KEYS.navMeta]);
const NAV_KEYS_LIST = [...NAV_KEYS];
// What sb:meta says of each kind: when it was loaded, from which files, where
// each file's entries start in the lists (navMerge Part), the lengths of the
// lists that was written for (navMerge metaFor) and, for ESE data, the mark
// that it is of today's shape (ESE_GEN).
const SCT_META = ["sctAt", "sctFiles", "sctParts", "sctEnd"];
const ESE_META = ["eseAt", "eseFiles", "eseParts", "eseEnd", "eseGen"];

/** Navdata is stored whole or not at all. The values that shrink are written
 *  before the ones that grow, so the store never holds more on the way than it
 *  does before or after — a set that fits is not refused half-way. When a
 *  write is refused all the same (storage full), what was written is put back
 *  and false comes back: the store is as it was. */
function storeTogether(writes: [string, any][]): boolean {
  const plan = writes
    .map(([k, v]) => {
      const was = storage.raw(k);
      return { k, v, was, grows: storedChars(v) - (was || "").length };
    })
    .sort((a, b) => a.grows - b.grows);
  const done: typeof plan = [];
  for (const w of plan) {
    if (!storage.set(w.k, w.v)) break;
    done.push(w);
  }
  if (done.length === plan.length) return true;
  // (the string itself goes back, so a value that would not parse is restored too)
  for (const w of done.reverse()) storage.restore(w.k, w.was);
  return false;
}

export default function DeckApp() {
  const { theme, toggle } = useTheme();
  const { toasts, toast } = useToasts();
  // STORAGE FULL: the first refused write opens the dialog; it stays closed
  // after LATER until a later write is refused again.
  const [storageAlert, setStorageAlert] = useState<{
    slot: string;
    usage: StorageUsage;
    reason: StorageReason;
    result: string;
  } | null>(null);
  const storageAlertRef = useRef(false);
  // Keys whose write was refused. A navdata key leaves it when it is stored
  // or cleared (sb:meta once no list is pending); any other key stays until a
  // FREE SPACE has stored everything; LATER does not empty it. FREE SPACE
  // retries the ones it has a source for — the pool, the navdata, the MAPS
  // choice of PREVIEW — and metaToStore reads it to know which kind of
  // navdata is in memory only.
  const refusedKeys = useRef<Set<string>>(new Set());
  // LATER buys a minute: the 2 s autosave would otherwise reopen the dialog
  // on the very next keystroke.
  const storageLaterAt = useRef(0);
  const slotNameAtFailure = useRef("");
  // The navdata store (IndexedDB) refused the navdata, or this start could not
  // read it: its own dialog — localStorage's quota and FREE SPACE have nothing
  // to do with it.
  const [navStoreAlert, setNavStoreAlert] = useState<{
    reason: "navdata" | "unread";
    detail: string;
    result: string;
    /** unread: NAVDATA shows navdata nonetheless (loaded at a start like this one) */
    showing?: boolean;
  } | null>(null);
  useEffect(
    () =>
      storage.onFailure((key, err, navStore) => {
        refusedKeys.current.add(key);
        if (navStore) {
          const e = err as any;
          const detail = [e?.name, e?.message].filter(Boolean).join(": ") || String(err);
          setNavStoreAlert((a) =>
            a?.reason === "navdata" ? a : { reason: "navdata", detail, result: "" },
          );
          return;
        }
        if (storageAlertRef.current) return;
        if (Date.now() - storageLaterAt.current < 60_000) return;
        storageAlertRef.current = true;
        const usage = storageUsage();
        // A quota error with a non-empty store is "full"; anything else (a
        // disabled or denied store) is a different problem with different advice.
        const reason: StorageReason = isQuotaError(err) && usage.total > 0 ? "full" : "unavailable";
        setStorageAlert({ slot: slotNameAtFailure.current, usage, reason, result: "" });
      }),
    [],
  );

  // ---------- slot-bound scenario ----------
  const boot = useMemo(() => slots.ensureActiveSlot(), []);
  const [slotName, setSlotName] = useState(boot.name);
  const [scenario, setScenario] = useState<any>(boot.scenario);
  const [slotList, setSlotList] = useState<string[]>(slots.listSlots());

  // ---------- workshop equipment (global, exactly as the classic shell) ----------
  const [waypoints, setWaypoints] = useState<any[]>([]);
  const [airports, setAirports] = useState<any[]>([]);
  const [positions, setPositions] = useState<any[]>([]);
  const [runways, setRunways] = useState<any[]>([]);
  const [stars, setStarsState] = useState<any[]>([]);
  const [copx, setCopx] = useState<any[]>([]);
  const [firBounds, setFirBounds] = useState<any>({});
  const [gates, setGates] = useState<any[]>([]);
  const [navMeta, setNavMeta] = useState<any>({});
  // What the navdata loader writes from: two loads landing between two
  // renders must not each start from the same, older navMeta.
  const navMetaRef = useRef<any>(navMeta);
  navMetaRef.current = navMeta;
  /** sb:meta as it may be stored while `writing` is being written: a kind
   *  whose last load was refused (its lists are in memory only) keeps the file
   *  names and time that are on disk, so sb:meta never names files whose
   *  lists were not stored with it. */
  const metaToStore = (m: any, writing: string[]) => {
    const unsaved = (keys: string[]) =>
      keys.some((k) => refusedKeys.current.has(k) && !writing.includes(k));
    const fromDisk = [
      ...(unsaved(SCT_KEYS) ? SCT_META : []),
      ...(unsaved(ESE_KEYS) ? ESE_META : []),
    ];
    if (!fromDisk.length) return m;
    const d = storage.get(KEYS.navMeta);
    const disk = d && typeof d === "object" ? d : {}; // (a bundle may have stored anything)
    const out = m && typeof m === "object" ? { ...m } : {};
    for (const f of fromDisk) {
      if (f in disk) out[f] = disk[f];
      else delete out[f];
    }
    return out;
  };
  /** sb:meta has just been stored: it is no longer pending once no list is. */
  const metaStored = () => {
    if (![...SCT_KEYS, ...ESE_KEYS].some((k) => refusedKeys.current.has(k)))
      refusedKeys.current.delete(KEYS.navMeta);
  };
  const [loaded, setLoaded] = useState(false);
  const [navAirac, setNavAirac] = useState("");
  const [poolAirac, setPoolAirac] = useState("");
  const [rampAgent, setRampAgent] = useState<any>({});
  const [rampConfig, setRampConfigState] = useState<any>(null);
  // EuroScope's AircraftPerformance.txt, parsed: the speed block of EXPORT (perf.ts)
  const [perf, setPerf] = useState<{ at: number; name: string; table: PerfTable } | null>(null);
  const [pool, setPool] = useState<any[]>([]);
  // The pool as of the latest change, for handlers that must read AND return
  // (a functional setState can't hand its result back to the caller).
  const poolRef = useRef<any[]>(pool);
  poolRef.current = pool;
  // ROUTE PROBLEMS: the deck asks before flights with a route error are used.
  const [routeAsk, setRouteAsk] = useState<RouteAsk | null>(null);
  // NAVDATA ALREADY LOADED: merge the new sector / ESE files in, or replace.
  const [navAsk, setNavAsk] = useState<NavAsk | null>(null);
  // The pool's route check reads the loaded navdata; the context (and its
  // per-entry cache) is rebuilt only when the navdata changes.
  const routeCtx = useMemo(
    () => buildRouteCheckCtx({ waypoints, airports, firBounds, stars }),
    [waypoints, airports, firBounds, stars],
  );
  // The flights whose ROUTE is wrong — what the deck asks about. Formalities
  // (type, aerodromes, level) stay marked in the pool but never ask; a rule
  // fills an empty route from its template, so "No route" asks only on the
  // board.
  const routeErrors = (entries: any[], rules = false) =>
    entries
      .map((entry) => ({ entry, f: routeError(checkPoolEntry(entry, routeCtx), { rules }) }))
      .filter(({ f }) => f)
      .map(({ entry, f }) => ({ entry, first: f!.msg }));
  const [vatsimCache, setVatsimCache] = useState<any>({
    pilots: [],
    icao: "",
    mode: "arr",
    fetchedAt: null,
  });
  const [simbriefCache, setSimbriefCache] = useState<any>({ ofp: null });

  // ---------- deck UI state ----------
  const [tray, setTray] = useState<TrayId>(null);
  const [setupSection, setSetupSection] = useState<"scenario" | "navdata">("scenario");
  const [buildSection, setBuildSection] = useState<"rules" | "manual" | "ground">("rules");
  const [editingAc, setEditingAc] = useState<any>(null); // aircraft object open in the drawer
  const [rewindOpen, setRewindOpen] = useState(false);
  const [boardFilter, setBoardFilter] = useState<"all" | "arr" | "dep">("all");
  const [shipped, setShipped] = useState<{ t: string } | null>(null);
  const [lastExport, setLastExport] = useState<slots.LastExport | null>(() =>
    slots.getLastExport(boot.name),
  );
  const [flashIds, setFlashIds] = useState<Set<string>>(new Set());
  const [rulesFocusId, setRulesFocusId] = useState<string | null>(null);
  const [update, setUpdate] = useState<UpdateInfo | null>(null);
  const boardRef = useRef<HTMLDivElement>(null);

  // ---------- initial load from localStorage ----------
  useEffect(() => {
    const g = (k: string, set: (v: any) => void) => {
      const v = storage.get(k);
      if (v) set(v);
    };
    g(KEYS.waypoints, setWaypoints);
    g(KEYS.airports, setAirports);
    g(KEYS.positions, setPositions);
    g(KEYS.runways, setRunways);
    g(KEYS.stars, setStarsState);
    g(KEYS.copx, setCopx);
    g(KEYS.firBounds, setFirBounds);
    g(KEYS.gates, setGates);
    // (file names and starts written for other lists than the ones stored —
    // a load made by 7.14.0 since, an import stored in part — are not theirs)
    g(KEYS.navMeta, (m) =>
      setNavMeta(
        metaFor(
          m,
          {
            waypoints: storage.get(KEYS.waypoints),
            airports: storage.get(KEYS.airports),
            runways: storage.get(KEYS.runways),
          },
          {
            positions: storage.get(KEYS.positions),
            stars: storage.get(KEYS.stars),
            copx: storage.get(KEYS.copx),
            gates: storage.get(KEYS.gates),
            firBounds: storage.get(KEYS.firBounds),
          },
        ),
      ),
    );
    g(KEYS.pool, setPool);
    g(KEYS.navAirac, setNavAirac);
    g(KEYS.poolAirac, setPoolAirac);
    g(KEYS.rampAgent, setRampAgent);
    g(KEYS.perf, setPerf);
    const rc = storage.get(KEYS.rampConfig);
    if (rc) {
      setRampConfigState(rc);
      setRampConfig(rc);
    }
    setLoaded(true);
    if (navUnread()) {
      const lists = [
        KEYS.waypoints,
        KEYS.airports,
        KEYS.runways,
        KEYS.positions,
        KEYS.stars,
        KEYS.copx,
        KEYS.gates,
      ];
      const showing =
        lists.some((k) => (storage.get(k) || []).length > 0) ||
        Object.keys(storage.get(KEYS.firBounds) || {}).length > 0;
      setNavStoreAlert({ reason: "unread", detail: "", result: "", showing });
    }
  }, []);

  // ---------- launch-time update check ----------
  // Deliberately late and deliberately quiet: the deck is usable while this
  // runs, and a failed check (offline, no release yet) never surfaces. The
  // browser build resolves null and never mounts the dialog.
  useEffect(() => {
    let live = true;
    const t = setTimeout(() => {
      checkForUpdate().then((u) => {
        if (live && u) setUpdate(u);
      });
    }, 1500);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, []);

  // ---------- autosave: active slot (2s), flush on hide ----------
  // sb:cur was the classic shell's live mirror; it is still READ once by
  // ensureActiveSlot to migrate a pre-slot install, but with that shell gone
  // writing the whole scenario there on every edit was pure cost.
  const scenarioRef = useRef(scenario);
  scenarioRef.current = scenario;
  const slotNameRef = useRef(slotName);
  slotNameRef.current = slotName;
  slotNameAtFailure.current = slotName;
  const loadedRef = useRef(false);
  loadedRef.current = loaded;
  const slotTimer = useRef<any>(null);
  useEffect(() => {
    if (!loaded) return;
    slotTimer.current = setTimeout(() => {
      slots.writeSlot(slotNameRef.current, scenario);
      setSlotList(slots.listSlots());
    }, 2000);
    return () => clearTimeout(slotTimer.current);
  }, [scenario, loaded]);
  useEffect(() => {
    const flush = () => {
      if (!loadedRef.current) return;
      clearTimeout(slotTimer.current);
      slots.writeSlot(slotNameRef.current, scenarioRef.current);
    };
    const onVis = () => {
      if (document.visibilityState === "hidden") flush();
    };
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", onVis);
    return () => {
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, []);

  // ---------- persistent mirrors (identical to the classic shell) ----------
  usePersist(pool, KEYS.pool, loaded);
  usePersist(navAirac, KEYS.navAirac, loaded);
  usePersist(poolAirac, KEYS.poolAirac, loaded);
  usePersist(rampAgent, KEYS.rampAgent, loaded);
  usePersist(rampConfig, KEYS.rampConfig, loaded, (v) => setRampConfig(v));
  usePersist(perf, KEYS.perf, loaded);
  useEffect(() => {
    if (!loaded) return;
    setStars(stars);
  }, [stars, loaded]);

  // ---------- one-time auto-load of navdata.json / pool.json from disk ----------
  useEffect(() => {
    if (!loaded) return;
    let cancelled = false;
    (async () => {
      const results: string[] = [];
      // (not where the stored navdata could not be read: the bundle would go
      // to localStorage and replace the stored navdata at the next start)
      if (!navUnread())
        try {
          const r = await fetch("navdata.json", { cache: "no-cache" });
          if (r.ok) {
            const b = await r.json();
            if (b.kind === "sweatbox-navdata") {
              const existingTs = Math.max(navMeta?.sctAt || 0, navMeta?.eseAt || 0);
              const bundleTs = b.exportedAt ? new Date(b.exportedAt).getTime() : 0;
              if (!existingTs || bundleTs > existingTs) {
                applyNavBundle(b);
                results.push(`navdata${b.airac ? ` (AIRAC ${b.airac})` : ""}`);
              }
            }
          }
        } catch {}
      try {
        // NOTE: a pool.json beside the app that carries MORE entries than
        // the stored pool REPLACES it — including entries edited or copied
        // in the pool since (7.9.0). Pre-existing behaviour, kept as is.
        const r = await fetch("pool.json", { cache: "no-cache" });
        if (r.ok) {
          const b = await r.json();
          if (b.kind === "sweatbox-pool") {
            if (!pool.length || (b.pool || []).length > pool.length) {
              applyPoolBundle(b);
              results.push(
                `pool${b.airac ? ` (AIRAC ${b.airac})` : ""}: ${(b.pool || []).length} entries`,
              );
            }
          }
        }
      } catch {}
      if (!cancelled && results.length) toast(`Loaded from disk: ${results.join(" · ")}`, "ok");
    })();
    return () => {
      cancelled = true;
    };
  }, [loaded]);

  function applyNavBundle(b: any) {
    // The lists go in one by one, and the bundle's own sb:meta after them.
    // What sb:meta says of a kind's lists as they stood — where each file's
    // entries start, the mark of today's ESE shape — must not stand over a
    // list of the bundle, should that last write be refused: it is taken off
    // the stored sb:meta as soon as one list of the kind is in and is another
    // than the one that was stored (a write that only makes the value
    // shorter). A kind whose stored lists are all still the ones from before
    // keeps all of it.
    const vouching = (k: string) =>
      SCT_KEYS.includes(k) ? ["sctParts"] : ESE_KEYS.includes(k) ? ["eseParts", "eseGen"] : [];
    const put = (k: string, v: any, set: (x: any) => void) => {
      set(v);
      const same = storage.raw(k) === JSON.stringify(v);
      if (!storage.set(k, v)) return;
      refusedKeys.current.delete(k);
      if (same) return;
      const stood = storage.get(KEYS.navMeta);
      const fields = vouching(k);
      if (stood && typeof stood === "object" && fields.some((f) => f in stood)) {
        const rest = { ...stood };
        for (const f of fields) delete rest[f];
        storage.set(KEYS.navMeta, rest);
      }
    };
    put(KEYS.waypoints, b.waypoints || [], setWaypoints);
    put(KEYS.airports, b.airports || [], setAirports);
    put(KEYS.positions, b.positions || [], setPositions);
    put(KEYS.runways, b.runways || [], setRunways);
    put(KEYS.stars, b.stars || [], setStarsState);
    put(KEYS.copx, b.copx || [], setCopx);
    put(KEYS.firBounds, b.firBounds || {}, setFirBounds);
    put(KEYS.gates, b.gates || [], setGates);
    // (what the bundle's sb:meta says of files goes with lists of the lengths
    // it keeps: a bundle put together otherwise is earlier data)
    const meta = metaFor(
      b.navMeta || { sctAt: Date.now(), eseAt: Date.now() },
      { waypoints: b.waypoints, airports: b.airports, runways: b.runways },
      {
        positions: b.positions,
        stars: b.stars,
        copx: b.copx,
        gates: b.gates,
        firBounds: b.firBounds,
      },
    );
    // In memory the bundle's own. On disk a kind with a list that was refused
    // keeps what sb:meta says of it there (metaToStore), as after a refused
    // load: the names and time of the data from before and — no list of the
    // bundle's among them — its starts and mark; with some of the bundle's
    // lists in, those two are gone (above) and nothing vouches for the mix
    // (oldEse goes by what it sees). FREE SPACE stores the missing lists with
    // the bundle's sb:meta.
    setNavMeta(meta);
    if (storage.set(KEYS.navMeta, metaToStore(meta, []))) metaStored();
    if (b.airac) setNavAirac(b.airac);
  }
  function applyPoolBundle(b: any) {
    const items = (b.pool || []).map((p: any) => ({
      ...p,
      id: p.id || crypto.randomUUID?.() || String(Math.random()),
    }));
    setPool(items);
    if (b.airac) setPoolAirac(b.airac);
  }

  // ---------- slot actions ----------
  const flushActiveSlot = useCallback(
    () => slots.writeSlot(slotNameRef.current, scenarioRef.current),
    [],
  );
  const boardSweep = () => {
    const el = boardRef.current;
    if (!el) return;
    el.classList.remove("dk-board-sweep");
    void el.offsetWidth;
    el.classList.add("dk-board-sweep");
  };
  // Everything the shell holds ABOUT the active slot moves together: the open
  // drawer, filter, tray, rewind strip, shipped state and last-export tab.
  // Every slot op lands here so none can carry another slot's drawer across
  // (SAVE on a drawer left open through Ctrl+N used to inject the previous
  // slot's aircraft into the new one).
  const enterSlot = (name: string, sc: any) => {
    slots.setActive(name);
    setSlotName(name);
    setScenario(sc);
    setBoardFilter("all");
    setEditingAc(null);
    setTray(null);
    setRewindOpen(false);
    setRouteAsk(null);
    setShipped(null);
    setLastExport(slots.getLastExport(name));
    boardSweep();
  };
  const switchSlot = (name: string) => {
    if (name === slotName) return;
    if (!flushActiveSlot()) {
      // Leaving now would drop every edit since the last save that went in.
      toast(
        `Storage is full — <b>${slotName}</b> could not be saved, so it stays open. Free space first (or delete / export other slots from their ⋯ menu).`,
        "err",
      );
      return;
    }
    const sc = slots.readSlot(name);
    if (!sc) {
      // Listed, but nothing readable behind it. "missing" is the storage-full
      // ghost: it was never written, so there is nothing to lose by opening it
      // empty. "corrupt" is left exactly as stored — DELETE is the way out.
      if (slots.readSlotStatus(name) === "missing") {
        toast(
          `<b>${name}</b> has no saved data — it was created while storage was full and never saved. Opening it empty.`,
          "warn",
        );
        enterSlot(name, { ...defaultScenario(), name });
      } else {
        toast(
          `<b>${name}</b> cannot be opened — its saved data is unreadable. Use ⋯ → DELETE to remove it.`,
          "err",
        );
      }
      return;
    }
    enterSlot(name, sc);
  };
  const newSlot = () => {
    flushActiveSlot();
    const name = slots.uniqueName("Untitled");
    const sc = { ...defaultScenario(), name };
    if (!slots.writeSlot(name, sc)) {
      toast(`Storage is full — <b>${name}</b> could not be created`, "err");
      return;
    }
    enterSlot(name, sc);
    setSlotList(slots.listSlots());
    toast(`New slot <b>${name}</b> — nothing was discarded`, "ok");
  };
  const renameSlot = (oldName: string, newName: string): string | null => {
    if (oldName === slotName) flushActiveSlot();
    const err = slots.renameSlot(oldName, newName);
    if (err) return err;
    if (oldName === slotName) {
      setSlotName(newName);
      setScenario((s: any) => ({ ...s, name: newName }));
    }
    setSlotList(slots.listSlots());
    return null;
  };
  const cloneSlot = (name: string) => {
    flushActiveSlot();
    const src = slots.readSlot(name);
    if (!src) {
      toast(
        slots.readSlotStatus(name) === "missing"
          ? `<b>${name}</b> has no saved data — nothing to clone`
          : `<b>${name}</b> cannot be cloned — its saved data is unreadable. Use ⋯ → DELETE.`,
        "err",
      );
      return;
    }
    const copy = slots.uniqueName(`${name} copy`);
    if (!slots.writeSlot(copy, { ...src, name: copy })) {
      toast(`Storage is full — <b>${name}</b> could not be cloned`, "err");
      return;
    }
    enterSlot(copy, { ...src, name: copy });
    setSlotList(slots.listSlots());
    // A pinned plate is copied verbatim, so the clone would ship over the
    // original's file — say so rather than let EXPORT overwrite it silently.
    toast(
      src.exportSettings
        ? `Cloned to <b>${copy}</b> — same export name as <b>${name}</b>, change it before shipping`
        : `Cloned to <b>${copy}</b>`,
      src.exportSettings ? "warn" : "ok",
    );
  };
  const removeSlot = (name: string) => {
    slots.deleteSlot(name);
    const list = slots.listSlots();
    if (name === slotName) {
      // The next slot must be one that can be opened: a readable one first,
      // then a never-saved one (opened empty), never an unreadable one. With
      // nothing suitable, a fresh Untitled — kept in memory if storage is
      // full, so the deck is never left without a scenario.
      const next =
        list.find((n) => slots.readSlotStatus(n) === "ok") ??
        list.find((n) => slots.readSlotStatus(n) === "missing");
      if (next !== undefined) {
        enterSlot(next, slots.readSlot(next) || { ...defaultScenario(), name: next });
      } else {
        const nn = slots.uniqueName("Untitled");
        const sc = { ...defaultScenario(), name: nn };
        slots.writeSlot(nn, sc);
        enterSlot(nn, sc);
      }
    }
    setSlotList(slots.listSlots());
    toast(`Deleted <b>${name}</b>`, "warn");
  };
  const importSlotBundle = (bundle: any) => {
    if (bundle?.kind !== "sweatbox-scenario" || !bundle.scenario) {
      toast("Not a scenario bundle", "err");
      return;
    }
    flushActiveSlot();
    const name = slots.uniqueName(bundle.scenario.name || "Imported");
    if (!slots.writeSlot(name, { ...bundle.scenario, name })) {
      toast(`Storage is full — the bundle could not be saved as <b>${name}</b>`, "err");
      return;
    }
    enterSlot(name, slots.readSlot(name));
    setSlotList(slots.listSlots());
    toast(`Bundle imported as <b>${name}</b> — current slot untouched`, "ok");
  };

  // ---------- snapshots / REWIND ----------
  const snapshot = useCallback((label: string) => {
    slots.pushSnap(slotNameRef.current, label, scenarioRef.current.aircraft || []);
  }, []);
  const rewindTo = (snap: slots.Snap) => {
    snapshot("before REWIND");
    setScenario((s: any) => ({ ...s, aircraft: JSON.parse(JSON.stringify(snap.aircraft)) }));
    setRewindOpen(false);
    boardSweep();
    toast(`Rewound to <b>${new Date(snap.t).toTimeString().slice(0, 5)}</b>`, "ok");
  };

  // ---------- RUN RULES (whole-scenario generalization of Apply all) ----------
  // `asked`: the ROUTE PROBLEMS question has been answered (or must not be
  // put); `skip`: pool entries left out because their route has an error.
  // With nothing flagged — or USE ANYWAY — the pool goes in whole, exactly as
  // before, so the rules generate what they always did.
  const runRules = (opts: { asked?: boolean; skip?: Set<string>; skipped?: number } = {}) => {
    // Read through the ref: the workbench live-commits edits on blur, and a
    // RUN RULES click can land before React re-renders this closure — the ref
    // always holds the freshest scenario.
    const sc = scenarioRef.current;
    const rules = sc.rules || [];
    if (!rules.length) {
      openTray("build", "rules");
      return;
    }
    const poolIn = opts.skip ? pool.filter((p: any) => !opts.skip!.has(p.id)) : pool;
    const ids = new Set(rules.map((r: any) => r.id));
    let ac = sc.aircraft.filter((a: any) => !a.ruleId || !ids.has(a.ruleId));
    const used = new Set<string>(ac.map((a: any) => a.callsign).filter(Boolean));
    // Claim-once: rules consume the flight-plan pool in list order, so a plan
    // taken by one rule cannot be emitted again by a later one.
    const claimed = new Set<string>();
    const fresh: any[] = [];
    const errors: string[] = [];
    const warnings: string[] = [];
    for (const r of rules) {
      const {
        aircraft: gen,
        error,
        warning,
      }: any = generateFromRule(
        r,
        waypoints,
        used,
        poolIn,
        copx,
        sc.boundaryFir,
        firBounds,
        undefined,
        claimed,
        // A rule with no home airport of its own inherits the scenario's —
        // the plate's ICAO (pinned, else derived from the slot name /
        // controllers). Never a hardcoded default.
        exportSettings.icao,
        // Sector-file airports: geometric "origin inside the FIR" and
        // climbing entries for traffic departing close to it (v10).
        airports,
      );
      if (error) {
        errors.push(`${r.name}: ${error}`);
        continue;
      }
      if (warning) warnings.push(`${r.name}: ${warning}`);
      fresh.push(...gen);
      ac = [...ac, ...gen];
    }
    // Flights the rules drew whose route has an error: ask before using them.
    if (!opts.asked) {
      const flagged = routeErrors(
        poolIn.filter((p: any) => claimed.has(claimKey(p))),
        true,
      );
      if (flagged.length) {
        // SKIP leaves out every pool entry with a route error, so the flights
        // drawn in their place are never flagged ones either.
        const skip = new Set(routeErrors(pool, true).map(({ entry }) => entry.id));
        setRouteAsk({
          kind: "rules",
          flagged,
          total: fresh.length,
          onUse: () => runRules({ asked: true }),
          onSkip: () => runRules({ asked: true, skip, skipped: flagged.length }),
        });
        return;
      }
    }
    snapshot("before RUN RULES");
    setTray(null);
    const skipNote = opts.skipped
      ? ` · ${opts.skipped} flight${opts.skipped === 1 ? "" : "s"} with route problems skipped`
      : "";
    if (warnings.length) toast(warnings.join("<br>"), "warn");
    setScenario({ ...sc, aircraft: sortByStart(ac) });
    setFlashIds(new Set(fresh.map((a) => a.id)));
    if (errors.length)
      toast(
        `${errors.length} rule${errors.length > 1 ? "s" : ""} failed:<br>${errors.join("<br>")}${skipNote}`,
        "err",
      );
    else
      toast(
        `${rules.length} rule${rules.length > 1 ? "s" : ""} → <b>${fresh.length} aircraft</b> regenerated${skipNote}`,
        "ok",
      );
    return fresh.length;
  };

  // ---------- export plate: scenario-owned, derived until the first edit ----------
  // The global sb:export key is only the "last used" mirror that seeds the
  // mentor-level fields of a slot that has not pinned a plate yet. No effect
  // touches this state: writes happen in the handler, so a mount, a slot switch
  // or a StrictMode replay can never stamp one slot's plate onto another.
  const [globalExport, setGlobalExport] = useState<any>(() => storage.get(KEYS.exportPrefs) || {});
  const knownAirports = useMemo(
    () => new Set<string>(airports.map((a: any) => String(a.name || "").toUpperCase())),
    [airports],
  );
  const { settings: exportSettings, pinned: exportPinned } = useMemo(
    () => deriveExportSettings(scenario, globalExport, knownAirports),
    [scenario, globalExport, knownAirports],
  );
  const setExport = (patch: Partial<ExportSettings>) => {
    setScenario((s: any) => ({
      ...s,
      exportSettings: {
        ...deriveExportSettings(s, globalExport, knownAirports).settings,
        ...patch,
      },
    }));
    const mirror = { ...exportSettings, ...patch };
    storage.set(KEYS.exportPrefs, mirror);
    setGlobalExport(mirror);
  };

  // ---------- live .scn output ----------
  // generateSweatbox reads exactly these five fields. Keying the deferred
  // input on them keeps plate and name edits from re-serialising the board.
  const genInput = useMemo(
    () => ({
      airportAlt: scenario.airportAlt,
      ils: scenario.ils,
      holdings: scenario.holdings,
      controllers: scenario.controllers,
      aircraft: scenario.aircraft,
    }),
    [scenario.airportAlt, scenario.ils, scenario.holdings, scenario.controllers, scenario.aircraft],
  );
  const deferredScenario = useDeferredValue(genInput);
  const deferredPP = useDeferredValue(initPseudoPilotFor(exportSettings));
  // The speed block: the loaded performance table and the scenario's two
  // switches. Without them the file is the one 7.14.0 wrote.
  const perfTable = perf?.table || null;
  const iasVariation = iasVariationOf(scenario.iasVariation);
  const icaoEquipment = scenario.icaoEquipment === true;
  const output = useMemo(
    () =>
      generateSweatbox(deferredScenario, waypoints, {
        initPseudoPilot: deferredPP,
        perf: perfTable,
        iasVariation,
        icaoEquipment,
      }),
    [deferredScenario, waypoints, deferredPP, perfTable, iasVariation, icaoEquipment],
  );
  // For the plate: the types the scenario flies, those the loaded table lacks,
  // and those of which an aircraft files 420 kt (perf.ts perfCover).
  const perfCover = useMemo(
    () => perfCoverOf(scenario.aircraft || [], perfTable),
    [scenario.aircraft, perfTable],
  );

  const tokens = exportSettings;
  const scnName = useMemo(() => buildExportName(tokens, "scenario"), [tokens]);
  const rulesetName = useMemo(() => buildExportName(tokens, "ruleset"), [tokens]);
  // "Ready" means the plate can produce a filename — all four tokens under the
  // convention, or a non-empty typed name.
  const tokensSet = nameIsReady(tokens);

  const exportScn = async () => {
    try {
      const r = await saveTextFile(scnName, output, "scenario");
      if (r.saved) {
        const t = new Date().toTimeString().slice(0, 5);
        setShipped({ t });
        const le = { path: r.path || scnName, t };
        setLastExport(le);
        slots.setLastExport(slotNameRef.current, le);
        toast(`Shipped <b class="font-mono">${scnName}</b>`, "ok");
        return true;
      }
    } catch (e: any) {
      toast("Save failed: " + (e.message || e), "err");
    }
    return false;
  };

  // ---------- aircraft drawer ----------
  const saveAircraft = (ac: any) => {
    const list = scenario.aircraft.filter((a: any) => a.id !== ac.id);
    list.push(ac);
    setScenario({ ...scenario, aircraft: sortByStart(list) });
    setEditingAc(null);
    setFlashIds(new Set([ac.id]));
    toast(`Saved <b class="font-mono">${ac.callsign || "aircraft"}</b>`, "ok");
  };
  const deleteAircraft = (id: string) => {
    setScenario({ ...scenario, aircraft: scenario.aircraft.filter((a: any) => a.id !== id) });
    setEditingAc(null);
  };

  // ---------- deck derived state + guidance ----------
  const navLoaded = waypoints.length > 0;
  const acCount = scenario.aircraft.length;
  const rating = scenario.rating || null;
  // One element breathes — a hint, never a gate.
  const breathe: string = !navLoaded
    ? "setup"
    : !acCount
      ? rating === "S1"
        ? "build"
        : "none" // ghost cards carry the guidance
      : !tokensSet
        ? "plate"
        : !shipped
          ? "export"
          : "none";

  const openTray = (id: TrayId, section?: string) => {
    setEditingAc(null);
    setRewindOpen(false);
    if (id === "setup") {
      // Navdata is the real prerequisite: SETUP lands there until it's loaded,
      // then skips straight to the scenario frame.
      if (section === "scenario" || section === "navdata") setSetupSection(section);
      else setSetupSection(navLoaded ? "scenario" : "navdata");
    }
    if (id === "build" && (section === "rules" || section === "manual" || section === "ground"))
      setBuildSection(section);
    setTray((cur) => (cur === id ? cur : id));
  };
  const openRuleFromBoard = (ruleId: string) => {
    setRulesFocusId(ruleId);
    openTray("build", "rules");
  };

  // ---------- keyboard ----------
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (editingAc) setEditingAc(null);
        else if (rewindOpen) setRewindOpen(false);
        else if (tray) setTray(null);
        return;
      }
      if (
        (e.ctrlKey || e.metaKey) &&
        !routeAsk &&
        !navAsk &&
        !(e.target as HTMLElement)?.closest?.("input,select,textarea")
      ) {
        if (e.key === "e") {
          e.preventDefault();
          document.getElementById("dk-export")?.click();
        }
        if (e.key === "r") {
          e.preventDefault();
          // The lever lives inside the TRAFFIC tray — run directly.
          runRules();
        }
        if (e.key === "n") {
          e.preventDefault();
          newSlot();
        }
        if (/^[1-9]$/.test(e.key)) {
          e.preventDefault();
          const list = slots.listSlots();
          const name = list[+e.key - 1];
          if (name) switchSlot(name);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // ---------- shared tray props ----------
  const trayProps = {
    scenario,
    onChange: setScenario,
    waypoints,
    airports,
    positions,
    runways,
    stars,
    copx,
    firBounds,
    gates,
    pool,
    rampAgent,
    rampConfig,
    toast,
    snapshot,
    close: () => setTray(null),
  };

  const titleFile = tokensSet
    ? `${scnName}`
    : `${(scenario.name || "scenario").replace(/[^a-z0-9]+/gi, "_")}.txt`;

  // ---------- writing again what storage refused ----------
  /** What is live in memory for each key FREE SPACE or TRY AGAIN can write again. */
  const liveValues = (): Record<string, () => any> => ({
    [KEYS.pool]: () => poolRef.current,
    [KEYS.waypoints]: () => waypoints,
    [KEYS.airports]: () => airports,
    [KEYS.positions]: () => positions,
    [KEYS.runways]: () => runways,
    [KEYS.stars]: () => stars,
    [KEYS.copx]: () => copx,
    [KEYS.firBounds]: () => firBounds,
    [KEYS.gates]: () => gates,
    [KEYS.navMeta]: () => navMeta,
    [KEYS.perf]: () => perf,
  });
  /** Navdata goes in again as it was loaded: the lists of a kind whole or not
   *  at all, with the sb:meta that names their files. Each kind on its own, so
   *  that one that still does not fit does not keep the other out — sb:meta
   *  then keeps the names that are on disk for it (metaToStore). Navdata kept
   *  apart is written behind, so each kind waits for the store's answer before
   *  the next (its refusal comes through storage.onFailure, back into
   *  refusedKeys). What could not be stored is added to `failed`. */
  const retryNav = async (failed: string[]) => {
    const live = liveValues();
    let stored = false;
    for (const [keys, what] of [
      [SCT_KEYS, "the sector data"],
      [ESE_KEYS, "the ESE data"],
    ] as const) {
      const ks = keys.filter((k) => refusedKeys.current.has(k));
      if (!ks.length) continue;
      const set: [string, any][] = ks.map((k) => [k, live[k]()]);
      if (storeTogether([...set, [KEYS.navMeta, metaToStore(navMeta, ks)]])) {
        for (const k of ks) refusedKeys.current.delete(k);
        if (navKeptApart()) {
          await storageSettled();
          if (ks.some((k) => refusedKeys.current.has(k))) {
            failed.push(what);
            continue;
          }
        }
        stored = true;
      } else failed.push(what);
    }
    const left = [...SCT_KEYS, ...ESE_KEYS].some((k) => refusedKeys.current.has(k));
    // sb:meta on its own (a refused CLEAR or import), or done with the last kind
    if (!left && !stored && !storage.set(KEYS.navMeta, navMeta)) failed.push("meta");
    else if (!left) refusedKeys.current.delete(KEYS.navMeta);
  };

  return (
    <div className="h-screen flex flex-col bg-bg text-tx1 font-sans overflow-hidden">
      {/* ===== titlebar ===== */}
      <div className="h-[34px] flex-none flex items-center px-3.5 bg-panel border-b border-bd1 relative">
        <div className="flex gap-[7px]">
          <span className="w-[9px] h-[9px] rounded-full bg-dotbtn" />
          <span className="w-[9px] h-[9px] rounded-full bg-dotbtn" />
          <span className="w-[9px] h-[9px] rounded-full bg-dotbtn" />
        </div>
        <div className="absolute inset-x-0 text-center font-mono text-[11px] text-tx7 tracking-[0.04em] pointer-events-none flex items-center justify-center gap-2">
          <span>{titleFile} — Sweatbox Builder</span>
          {rating && <span className="dk-rating pointer-events-none">{rating}</span>}
        </div>
        <div className="absolute right-3 top-1/2 -translate-y-1/2">
          <ThemeToggle theme={theme} onToggle={toggle} />
        </div>
      </div>

      {/* ===== main grid ===== */}
      <div className="flex-1 grid grid-cols-[232px_minmax(0,1fr)_380px] min-h-0">
        <SlotRail
          slotList={slotList}
          active={slotName}
          activeScenario={scenario}
          airac={navAirac}
          onSwitch={switchSlot}
          onNew={newSlot}
          onRename={renameSlot}
          onClone={cloneSlot}
          onDelete={removeSlot}
          onImportBundle={importSlotBundle}
          trayOpen={!!tray}
          toast={toast}
        />

        {/* board zone hosts the trays + rewind strip */}
        <div className="relative flex flex-col min-w-0 min-h-0 bg-bg">
          <TrafficBoard
            ref={boardRef}
            scenario={scenario}
            onChange={setScenario}
            filter={boardFilter}
            setFilter={setBoardFilter}
            flashIds={flashIds}
            onEdit={setEditingAc}
            onOpenRule={openRuleFromBoard}
            onOpenTray={openTray}
            onSnapshot={snapshot}
            onRewind={() => {
              setTray(null);
              setRewindOpen((v) => !v);
            }}
            onAddAc={() => {
              setTray(null);
              setEditingAc("new");
            }}
            toast={toast}
          />
          {rewindOpen && <RewindStrip snaps={slots.listSnaps(slotName)} onRestore={rewindTo} />}
          <SetupTray
            open={tray === "setup"}
            section={setupSection}
            setSection={setSetupSection}
            {...trayProps}
            navMeta={navMeta}
            airac={navAirac}
            onSetAirac={setNavAirac}
            onApplyNavBundle={applyNavBundle}
            onAskNav={setNavAsk}
            onLoadNav={(n: any) => {
              // One call for both kinds, so one navMeta is written: a package
              // dropped whole loads its .sct and its .ese in the same breath.
              const m = { ...navMetaRef.current };
              const writes: [string, any][] = [];
              if (n.sct) {
                const d = n.sct.data;
                setWaypoints(d.waypoints);
                setAirports(d.airports);
                setRunways(d.runways);
                writes.push(
                  [KEYS.waypoints, d.waypoints],
                  [KEYS.airports, d.airports],
                  [KEYS.runways, d.runways],
                );
                m.sctAt = Date.now();
                m.sctFiles = n.sct.files || [];
                m.sctParts = n.sct.parts || [];
                m.sctEnd = sctLengths(d);
              }
              if (n.ese) {
                const d = n.ese.data;
                setPositions(d.positions);
                setStarsState(d.stars || []);
                setCopx(d.copx || []);
                setFirBounds(d.firBounds || {});
                setGates(d.gates || []);
                writes.push(
                  [KEYS.positions, d.positions],
                  [KEYS.stars, d.stars || []],
                  [KEYS.copx, d.copx || []],
                  [KEYS.firBounds, d.firBounds || {}],
                  [KEYS.gates, d.gates || []],
                );
                m.eseAt = Date.now();
                m.eseFiles = n.ese.files || [];
                m.eseParts = n.ese.parts || [];
                m.eseEnd = eseLengths(d);
                // all of the ESE data is of today's shape: a REPLACE parsed it
                // now, and a MERGE is only offered into data that is (oldEse)
                m.eseGen = ESE_GEN;
              }
              const lists = writes.map(([k]) => k);
              writes.push([KEYS.navMeta, metaToStore(m, lists)]);
              navMetaRef.current = m;
              setNavMeta(m);
              // Stored whole or not at all (storeTogether). After a refusal
              // the navdata on disk is the one from before this load, not a
              // mix of the two under the new file names; every key of the load
              // counts as unsaved, and FREE SPACE in the STORAGE FULL dialog
              // that is open by then writes them from memory, again as a set.
              if (storeTogether(writes)) {
                for (const k of lists) refusedKeys.current.delete(k);
                metaStored();
              } else {
                for (const [k] of writes) refusedKeys.current.add(k);
                // the dialog measured the store in the middle of the write
                setStorageAlert((a) => a && { ...a, usage: storageUsage() });
              }
            }}
            onResetSct={() => {
              setWaypoints([]);
              setAirports([]);
              setRunways([]);
              storage.del(KEYS.waypoints);
              storage.del(KEYS.airports);
              storage.del(KEYS.runways);
              for (const k of SCT_KEYS) refusedKeys.current.delete(k);
              const m = { ...navMeta, sctAt: null, sctFiles: [] };
              delete m.sctParts;
              delete m.sctEnd;
              setNavMeta(m);
              if (storage.set(KEYS.navMeta, metaToStore(m, SCT_KEYS))) metaStored();
            }}
            onResetEse={() => {
              setPositions([]);
              setStarsState([]);
              setCopx([]);
              setFirBounds({});
              setGates([]);
              storage.del(KEYS.positions);
              storage.del(KEYS.stars);
              storage.del(KEYS.copx);
              storage.del(KEYS.firBounds);
              storage.del(KEYS.gates);
              for (const k of ESE_KEYS) refusedKeys.current.delete(k);
              const m = { ...navMeta, eseAt: null, eseFiles: [] };
              delete m.eseParts;
              delete m.eseEnd;
              delete m.eseGen;
              setNavMeta(m);
              if (storage.set(KEYS.navMeta, metaToStore(m, ESE_KEYS))) metaStored();
            }}
            onLoadRampAgent={(p: any) => setRampAgent((prev: any) => ({ ...prev, [p.icao]: p }))}
            onLoadRampConfig={setRampConfigState}
            onResetRampAgent={() => {
              setRampAgent({});
              setRampConfigState(null);
            }}
            perf={perf}
            onLoadPerf={setPerf}
            onResetPerf={() => setPerf(null)}
          />
          <FplnPoolTray
            open={tray === "pool"}
            {...trayProps}
            simbriefCache={simbriefCache}
            setSimbriefCache={setSimbriefCache}
            vatsimCache={vatsimCache}
            setVatsimCache={setVatsimCache}
            onAddToPool={(items: any[], source: string) => {
              setPool((prev) => addToPool(prev, items, source));
            }}
            onDeleteFromPool={(ids: string[]) =>
              setPool((prev) => prev.filter((p) => !ids.includes(p.id)))
            }
            onUpdatePool={(id: string, value: any) => {
              // Same ref discipline as duplicate: the tray needs to know
              // whether the store accepted the edit (it re-validates against
              // the pool as it is NOW, which may have changed under the row).
              const next = updatePoolEntry(poolRef.current, id, value);
              if (next === poolRef.current) return false;
              poolRef.current = next;
              setPool(next);
              return true;
            }}
            onDuplicatePool={(ids: string[], n: number) => {
              // Copies are whole entries under a fresh callsign (see
              // duplicatePoolEntries); the tray words the toast from `made`.
              // Read through the ref so two calls in one tick build on each
              // other instead of on the same render's pool.
              const r = duplicatePoolEntries(poolRef.current, ids, n);
              poolRef.current = r.pool;
              setPool(r.pool);
              return r;
            }}
            onStripDctPool={(ids: string[]) => {
              const r = stripDctFromPool(poolRef.current, ids);
              if (r.changed) {
                poolRef.current = r.pool;
                setPool(r.pool);
              }
              return r.changed;
            }}
            poolAirac={poolAirac}
            onSetPoolAirac={setPoolAirac}
            onImportPool={applyPoolBundle}
            routeCtx={routeCtx}
            navAirac={navAirac}
            onAddToBoard={(entries: any[], done?: () => void) => {
              const add = (list: any[], skipped = 0) => {
                const acs = list.map((e) => poolToAc(e, false));
                setScenario((s: any) => ({
                  ...s,
                  aircraft: sortByStart([...s.aircraft, ...acs]),
                }));
                setFlashIds(new Set(acs.map((a) => a.id)));
                setTray(null);
                done?.();
                toast(
                  `${acs.length} aircraft → board${skipped ? ` · ${skipped} with route problems skipped` : ""}`,
                  "ok",
                );
              };
              const flagged = routeErrors(entries);
              if (!flagged.length) return add(entries);
              const bad = new Set(flagged.map((f) => f.entry));
              const keep = entries.filter((e) => !bad.has(e));
              setRouteAsk({
                kind: "board",
                flagged,
                total: entries.length,
                skipEmpty: !keep.length,
                onUse: () => add(entries),
                onSkip: () => add(keep, flagged.length),
              });
            }}
          />
          <BuildTray
            open={tray === "build"}
            section={buildSection}
            setSection={setBuildSection}
            {...trayProps}
            rulesetName={tokensSet ? rulesetName : ""}
            scenarioHome={exportSettings.icao}
            focusRuleId={rulesFocusId}
            clearFocus={() => setRulesFocusId(null)}
            rating={rating}
            onAddAc={() => {
              setTray(null);
              setEditingAc("new");
            }}
            onRunRules={runRules}
            estRuleAc={(scenario.rules || []).reduce(
              (s: number, r: any) =>
                s + (Math.floor((+r.duration || 0) / Math.max(1, 60 / (+r.rate || 1))) + 1 || 0),
              0,
            )}
            onGroundGenerated={(count: number) => {
              setTray(null);
              toast(`${count} ground aircraft spawned`, "ok");
            }}
          />
          <PreviewTray
            open={tray === "preview"}
            close={() => setTray(null)}
            output={output}
            waypoints={waypoints}
            airports={airports}
            runways={runways}
            stars={stars}
            toast={toast}
            icao={seedFromName(scenario?.name).icao || ""}
          />
        </div>

        {/* output zone hosts the aircraft drawer */}
        <div className="relative flex flex-col min-h-0 bg-panel border-l border-bd1">
          <OutputPane output={output} navLoaded={navLoaded} shipped={shipped} />
          {editingAc && (
            <AircraftDrawer
              aircraft={editingAc}
              waypoints={waypoints}
              onSave={saveAircraft}
              onCancel={() => setEditingAc(null)}
              onDelete={deleteAircraft}
            />
          )}
        </div>
      </div>

      {/* ===== command dock ===== */}
      <CommandDock
        navLoaded={navLoaded}
        acCount={acCount}
        poolCount={pool.length}
        tokens={tokens}
        setTokens={(t: any) =>
          setExport({
            nameMode: t.nameMode,
            customName: t.customName,
            icao: t.icao,
            version: t.version,
            config: t.config,
            configNum: t.configNum,
          })
        }
        tokensSet={tokensSet}
        exportPinned={exportPinned}
        scnName={scnName}
        controllers={(scenario.controllers || []).filter((c: any) => c.callsign)}
        autoPP={exportSettings.autoAssign}
        setAutoPP={(v: boolean) => setExport({ autoAssign: v })}
        ppMode={exportSettings.ppMode}
        setPpMode={(m: "list" | "custom") => setExport({ ppMode: m })}
        ppList={exportSettings.ppList}
        setPpList={(v: string) => setExport({ ppList: v })}
        ppCustom={exportSettings.ppCustom}
        setPpCustom={(v: string) => setExport({ ppCustom: v })}
        iasVariation={iasVariation}
        setIasVariation={(v: number | null) => setScenario((s: any) => ({ ...s, iasVariation: v }))}
        icaoEquipment={icaoEquipment}
        setIcaoEquipment={(v: boolean) => setScenario((s: any) => ({ ...s, icaoEquipment: v }))}
        perfCover={perfCover}
        lastExport={lastExport}
        breathe={breathe}
        onOpenTray={openTray}
        onExport={exportScn}
        toast={toast}
      />

      {update && !storageAlert && !navStoreAlert && (
        <UpdateDialog
          info={update}
          onUpdate={(onProgress) => installUpdate(update, onProgress)}
          onSkip={() => {
            skipVersion(update.version);
            setUpdate(null);
            toast(
              `Staying on ${update.currentVersion} — you'll be asked again at the next release`,
              "ok",
            );
          }}
          onLater={() => setUpdate(null)}
        />
      )}
      {navStoreAlert && !storageAlert && (
        <StorageDialog
          slot={slotNameRef.current}
          usage={storageUsage()}
          reason={navStoreAlert.reason}
          result={navStoreAlert.result}
          detail={navStoreAlert.detail}
          showing={navStoreAlert.showing}
          onFreeSpace={() => {}}
          onRetry={async () => {
            if (navStoreAlert.reason === "unread") return window.location.reload();
            const failed: string[] = [];
            // (the store writes behind: retryNav waits for each kind's answer)
            await retryNav(failed);
            const left = NAV_KEYS_LIST.some((k) => refusedKeys.current.has(k));
            if (!failed.length && !left) {
              setNavStoreAlert(null);
              toast("Navdata stored", "ok");
            } else
              setNavStoreAlert((a) =>
                a
                  ? {
                      ...a,
                      result:
                        "Refused again. Free disk space, or restart the app and load the files again.",
                    }
                  : a,
              );
          }}
          onLater={() => setNavStoreAlert(null)}
        />
      )}
      {storageAlert && (
        <StorageDialog
          slot={storageAlert.slot}
          usage={storageAlert.usage}
          reason={storageAlert.reason}
          result={storageAlert.result}
          onFreeSpace={async () => {
            const freed = slots.purgeSnapshots();
            const failed: string[] = [];
            if (!slots.writeSlot(slotNameRef.current, scenarioRef.current))
              failed.push(slotNameRef.current);
            const refused = [...refusedKeys.current];
            const live = liveValues();
            let navTried: Promise<void> | null = null;
            // (navdata kept apart that the database refuses is NAVDATA NOT
            // STORED's to say, not localStorage's)
            const navFailed: string[] = [];
            for (const k of refused) {
              if (!NAV_KEYS.has(k)) {
                if (k === KEYS.previewMaps) {
                  // (the tray keeps no key when no unit differs from its default)
                  const choice = mapsChoice.now;
                  if (choice && !Object.keys(choice).length) storage.del(k);
                  else if (choice && !storage.set(k, choice)) failed.push("previewmaps");
                } else if (live[k] && !storage.set(k, live[k]()))
                  failed.push(k === KEYS.perf ? "the performance table" : k.replace(/^sb:/, ""));
              } else if (!navTried) navTried = retryNav(navFailed);
            }
            setSlotList(slots.listSlots());
            // Navdata kept apart is written behind: a refusal of it comes while
            // the store settles, and its own dialog says so — or, stored now,
            // no longer has anything to say.
            await navTried;
            await storageSettled();
            if (!navKeptApart()) failed.push(...navFailed);
            if (!NAV_KEYS_LIST.some((k) => refusedKeys.current.has(k)))
              setNavStoreAlert((a) => (a?.reason === "navdata" ? null : a));
            if (!failed.length) {
              for (const k of [...refusedKeys.current])
                if (!(navKeptApart() && NAV_KEYS.has(k))) refusedKeys.current.delete(k);
              storageAlertRef.current = false;
              setStorageAlert(null);
              toast(
                `Freed ${Math.round(freed / 1024)} KB of REWIND history — <b>${slotNameRef.current}</b> saved`,
                "ok",
              );
            } else {
              setStorageAlert({
                slot: slotNameRef.current,
                usage: storageUsage(),
                reason: "full",
                result: `Freed ${Math.round(freed / 1024)} KB — still not enough for ${failed.join(", ")}. Export what you want to keep and delete scenarios from the rail.`,
              });
            }
          }}
          onLater={() => {
            storageAlertRef.current = false;
            storageLaterAt.current = Date.now();
            setStorageAlert(null);
          }}
        />
      )}
      {routeAsk && <RouteCheckDialog ask={routeAsk} onClose={() => setRouteAsk(null)} />}
      {navAsk && <NavLoadDialog ask={navAsk} onClose={() => setNavAsk(null)} />}
      <Toasts toasts={toasts} />
    </div>
  );
}
