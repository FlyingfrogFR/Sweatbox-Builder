// NavdataSection.tsx — deck-native navdata (SETUP → NAVDATA). Replaces the
// legacy slate-styled NavdataPanel inside FLIGHTDECK: source cards with real
// drag & drop, a count strip, and one filtered data explorer instead of four
// stacked tables. Same parsing and callbacks as the classic panel — only the
// surface changed. This is the one place with more than one import button
// (sector file, ESE file, RampAgent, navdata bundle), so each says exactly
// what it takes.
//
// 7.15.0 — the sector and ESE cards take several files, and files can be
// combined: when data of that kind is already loaded the deck asks MERGE or
// REPLACE (NavLoadDialog) instead of replacing without a word. The combining
// itself is state/navMerge.ts.
import { useState, useEffect, useMemo, useRef } from "react";
import { Icon } from "../ui/Icon";
import { DeckKey, HoldKey, Latch } from "./ui";
import { parseSectorFile } from "../parsers/sct";
import { parseESE } from "../parsers/ese";
import { parseRampAgent } from "../core/ramp";
import { parsePerformance } from "../core/perf";
import { downloadJsonBundle, readJsonFile, readTextFile } from "../io/bundles";
import { wrongKindMessage } from "../state/bundleKind";
import { storage, storageUsage, navKeptApart, KEYS } from "../state/storage";
import {
  combineSct,
  combineEse,
  sctTake,
  eseTake,
  sctChanged,
  eseChanged,
  emptySct,
  emptyEse,
  fileList,
  partList,
  namedFirst,
  oldEse,
  starsThrough,
  storedChars,
  EARLIER,
  type SctData,
  type EseData,
} from "../state/navMerge";
import type { NavAsk } from "./NavLoadDialog";

type Explorer = "waypoints" | "gates" | "stars" | "ramp";

type NavKind = "sct" | "ese";
interface NavFile {
  kind: NavKind;
  name: string;
  data: any;
  /** the entry of the loaded file list this file stands for by what it holds (navMerge Take) */
  stands?: number;
}
const PASTED = "pasted text";
const SCT_KEYS = [KEYS.waypoints, KEYS.airports, KEYS.runways];
const ESE_KEYS = [KEYS.positions, KEYS.stars, KEYS.copx, KEYS.gates, KEYS.firBounds];
// What the app's storage takes — the "roughly 5 MB" of StorageDialog, in characters.
// (Navdata kept apart in IndexedDB, as since 7.16.0, does not count against it.)
const STORAGE_CHARS = 5 * 1024 * 1024;
// Toasts take HTML; a file name is not ours.
const esc = (s: string) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;");
const plural = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;
const sctHolds = (d: SctData) =>
  `${plural(d.waypoints.length, "waypoint")} · ${plural(d.airports.length, "airport")} · ${plural(d.runways.length, "runway")}`;
const eseHolds = (d: EseData) => {
  const firs = Object.keys(d.firBounds || {}).length;
  return `${plural(d.positions.length, "position")} · ${plural(d.stars.length, "STAR")} · ${d.copx.length} COPX · ${plural(d.gates.length, "gate")}${firs ? ` · ${plural(firs, "FIR outline")}` : ""}`;
};
// The file names kept with the navdata; a bundle from elsewhere may hold anything there.
const listOf = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && !!x) : [];
const eseEmpty = (d: EseData) =>
  !d.positions.length &&
  !d.stars.length &&
  !d.copx.length &&
  !d.gates.length &&
  !Object.keys(d.firBounds || {}).length;

const fmtTs = (ts: number) =>
  ts
    ? new Date(ts).toLocaleString([], {
        day: "numeric",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
      })
    : null;

function CountCard({ label, value, on }: { label: string; value: number | string; on?: boolean }) {
  return (
    <div className="bg-inset border border-bd1 rounded-lg px-3 py-2">
      <div className={`font-mono text-[17px] leading-none ${on ? "text-tx1" : "text-tx8"}`}>
        {value}
      </div>
      <div className="text-[9px] font-bold tracking-[0.1em] text-tx8 mt-1.5">{label}</div>
    </div>
  );
}

/** A file source: drag & drop zone + load key + optional paste fallback. */
function SourceCard({
  title,
  hint,
  accept,
  loaded,
  summary,
  parsedAt,
  files,
  onFile,
  onPaste,
  onClear,
  pastePlaceholder,
  multiple = false,
  loadLabel,
  // a load key with no PASTE beside it is a lone action: neutral (TONES.md rule 2)
  loadTone = "cy",
}: any) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [pasting, setPasting] = useState(false);
  const [text, setText] = useState("");

  return (
    <div
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        const files = Array.from(e.dataTransfer.files || []);
        if (files.length) onFile(multiple ? files : [files[0]]);
      }}
      className={`rounded-xl border transition-colors ${
        over
          ? "border-cy-fg bg-cy-soft"
          : loaded
            ? "border-gn-bd bg-gn-bg/40"
            : "border-dashed border-bd4 bg-inset/40"
      }`}
    >
      <div className="p-3.5">
        {/* row 1 — identity + actions */}
        <div className="flex items-center gap-3">
          <span className={loaded ? "text-gn-fg" : "text-tx7"}>
            <Icon name={loaded ? "check" : "database"} size={16} />
          </span>
          <span className="text-[12.5px] font-semibold text-tx1 flex-1 min-w-0 truncate">
            {title}
          </span>
          <div className="flex items-center gap-1.5 flex-none">
            <DeckKey size="sm" tone={loadTone} onClick={() => inputRef.current?.click()}>
              <Icon name="upload" size={12} />
              {loadLabel}
            </DeckKey>
            {onPaste && (
              <DeckKey
                size="sm"
                onClick={() => setPasting((v) => !v)}
                title="Paste the file contents instead"
              >
                PASTE
              </DeckKey>
            )}
            {loaded && onClear && (
              <HoldKey onHold={onClear} title="Hold to clear this data">
                CLEAR
              </HoldKey>
            )}
          </div>
        </div>
        {/* row 2 — full width, so counts and timestamps never fight the keys */}
        <div className="mt-1.5 pl-[28px] text-[10.5px] leading-snug">
          {loaded ? (
            <span className="flex items-baseline gap-2 flex-wrap">
              <span className="font-mono text-gn-fg">{summary}</span>
              {parsedAt && <span className="text-tx8">· parsed {parsedAt}</span>}
              {files && (
                <span className="text-tx8 break-all" data-nav-files>
                  · from {files}
                </span>
              )}
            </span>
          ) : (
            <span className="text-tx7">{hint}</span>
          )}
        </div>
      </div>
      {pasting && onPaste && (
        <div className="px-3.5 pb-3.5">
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={pastePlaceholder}
            className="w-full h-28 bg-inset border border-bd3 rounded-lg p-2.5 font-mono text-[11px] text-tx2 outline-none focus:border-cy-fg"
          />
          <div className="flex gap-2 mt-2">
            <DeckKey
              size="sm"
              onClick={async () => {
                if (!text.trim()) return;
                // The text stays until it is loaded: CANCEL in the MERGE or
                // REPLACE question must not lose it.
                if ((await onPaste(text)) === false) return;
                setText("");
                setPasting(false);
              }}
            >
              PARSE PASTED
            </DeckKey>
            <DeckKey size="sm" onClick={() => setPasting(false)}>
              CANCEL
            </DeckKey>
          </div>
        </div>
      )}
      <input
        ref={inputRef}
        type="file"
        accept={accept}
        multiple={multiple}
        className="hidden"
        onChange={(e) => {
          const files = Array.from(e.target.files || []);
          e.target.value = "";
          if (files.length) onFile(files);
        }}
      />
    </div>
  );
}

export function NavdataSection({
  waypoints,
  airports,
  positions,
  runways,
  stars,
  copx,
  firBounds,
  gates,
  navMeta,
  airac,
  onSetAirac,
  onLoadNav,
  onAskNav,
  onResetSct,
  onResetEse,
  onImportBundle,
  rampAgent,
  rampConfig,
  onLoadRampAgent,
  onLoadRampConfig,
  onResetRampAgent,
  perf,
  onLoadPerf,
  onResetPerf,
  toast,
}: any) {
  const [airacInput, setAiracInput] = useState(airac || "");
  useEffect(() => setAiracInput(airac || ""), [airac]);
  const [explorer, setExplorer] = useState<Explorer>("waypoints");
  const [filter, setFilter] = useState("");
  const bundleRef = useRef<HTMLInputElement>(null);
  const reading = useRef(false);
  useEffect(() => setFilter(""), [explorer]);

  const rampAirports = useMemo(() => Object.keys(rampAgent || {}).sort(), [rampAgent]);
  const f = filter.trim().toUpperCase();

  const rows = useMemo(() => {
    if (explorer === "waypoints")
      return (f ? waypoints.filter((w: any) => w.name.includes(f)) : waypoints).slice(0, 300);
    if (explorer === "gates")
      return (
        f
          ? gates.filter(
              (g: any) => g.icao.includes(f) || String(g.label).toUpperCase().includes(f),
            )
          : gates
      ).slice(0, 300);
    if (explorer === "stars")
      return (
        f
          ? stars.filter((s: any) =>
              [s.airport, s.runway, s.name, s.iaf].some((x: any) =>
                String(x || "")
                  .toUpperCase()
                  .includes(f),
              ),
            )
          : stars
      ).slice(0, 300);
    return (f ? rampAirports.filter((i) => i.includes(f)) : rampAirports).slice(0, 300);
  }, [explorer, f, waypoints, gates, stars, rampAirports]);

  // ---------- loaders ----------
  const sctLoaded = waypoints.length > 0 || airports.length > 0 || runways.length > 0;
  const eseLoaded =
    positions.length > 0 ||
    stars.length > 0 ||
    copx.length > 0 ||
    gates.length > 0 ||
    Object.keys(firBounds || {}).length > 0;

  /** What MERGE or REPLACE would make of these files: nothing is stored here. */
  function planNav(mode: "merge" | "replace", sct: NavFile[], ese: NavFile[]) {
    const keep = mode === "merge";
    return {
      sct: sct.length
        ? combineSct(
            keep ? { waypoints, airports, runways } : emptySct(),
            sct.map((g) => g.data),
          )
        : null,
      ese: ese.length
        ? combineEse(
            keep ? { positions, stars, copx, gates, firBounds: firBounds || {} } : emptyEse(),
            ese.map((g) => g.data),
          )
        : null,
    };
  }
  function applyNav(
    mode: "merge" | "replace",
    sct: NavFile[],
    ese: NavFile[],
    left: string[],
    plan = planNav(mode, sct, ese),
  ) {
    // "Merged" only where there was something to merge into.
    const intoSct = mode === "merge" && sctLoaded;
    const intoEse = mode === "merge" && eseLoaded;
    // With the names, where each file's entries start in the lists (parts):
    // a later load knows a file by what it brought, whatever it is called.
    const named = (l: NavFile[]) => l.map((g) => g.name);
    const stood = (l: NavFile[]) => l.map((g) => g.stands ?? -1);
    onLoadNav({
      sct: plan.sct && {
        data: plan.sct.data,
        files: fileList(navMeta?.sctFiles, named(sct), intoSct, stood(sct)),
        parts: partList(
          navMeta?.sctParts,
          navMeta?.sctFiles,
          [waypoints.length, airports.length, runways.length],
          named(sct),
          plan.sct.from,
          intoSct,
          stood(sct),
        ),
      },
      ese: plan.ese && {
        data: plan.ese.data,
        files: fileList(navMeta?.eseFiles, named(ese), intoEse, stood(ese)),
        parts: partList(
          navMeta?.eseParts,
          navMeta?.eseFiles,
          [positions.length, stars.length],
          named(ese),
          plan.ese.from,
          intoEse,
          stood(ese),
        ),
      },
    });
    const names = (l: NavFile[]) => `<b>${esc(l.map((g) => g.name).join(" + "))}</b>`;
    if (plan.sct) {
      const st = plan.sct.stats;
      // against loaded data the loaded fix stays; between two new files, the first one's
      const clash =
        (st.elsewhere.length
          ? ` · ${plural(st.elsewhere.length, "fix name")} at another place: the loaded fix stays`
          : "") +
        (st.between.length
          ? ` · ${plural(st.between.length, "fix name")} at different places in these files: the first one listed stays`
          : "");
      toast(
        intoSct
          ? `${names(sct)} merged — +${plural(st.waypoints.added, "waypoint")} · +${plural(st.airports.added, "airport")} · +${plural(st.runways.added, "runway")}${clash}`
          : `${names(sct)} — ${sctHolds(plan.sct.data)}${clash}`,
        "ok",
      );
    }
    if (plan.ese) {
      const st = plan.ese.stats;
      const firs =
        (st.firs.added.length ? ` · +${plural(st.firs.added.length, "FIR outline")}` : "") +
        (st.firs.joined.length ? ` · ${plural(st.firs.joined.length, "FIR outline")} joined` : "");
      toast(
        intoEse
          ? `${names(ese)} merged — +${plural(st.positions.added, "position")} · +${plural(st.stars.added, "STAR")} · +${st.copx.added} COPX · +${plural(st.gates.added, "gate")}${firs}`
          : `${names(ese)} — ${eseHolds(plan.ese.data)}`,
        "ok",
      );
    }
    if (left.length) toast(`Left out: ${esc(left.join(" · "))}`, "warn");
  }

  /** Read what was dropped, picked or pasted on a card, then load it — asking
   *  first when data of that kind is already loaded. A file goes by its
   *  extension when it is .sct or .ese (a whole package dropped on either card
   *  sorts itself out) and by the card it landed on otherwise. */
  async function loadNav(card: NavKind, files: File[], pasted?: string): Promise<boolean> {
    // One load at a time: what is read below is merged into the navdata as it
    // is NOW, and a second load started meanwhile would merge into the same.
    if (reading.current) {
      toast("Still reading the previous files", "warn");
      return false;
    }
    reading.current = true;
    let asked: { done: Promise<boolean> };
    try {
      asked = await readNav(card, files, pasted);
    } finally {
      reading.current = false;
    }
    // Resolves once the files are loaded (true) or the question is cancelled.
    return asked.done;
  }
  async function readNav(
    card: NavKind,
    files: File[],
    pasted?: string,
  ): Promise<{ done: Promise<boolean> }> {
    const settled = (v: boolean) => ({ done: Promise.resolve(v) });
    const sources =
      pasted !== undefined
        ? [{ name: PASTED, text: async () => pasted }]
        : files.map((f) => ({ name: f.name, text: () => readTextFile(f) }));
    const got: NavFile[] = [];
    const left: string[] = [];
    for (const src of sources) {
      const kind: NavKind = /\.ese$/i.test(src.name)
        ? "ese"
        : /\.sct$/i.test(src.name)
          ? "sct"
          : card;
      try {
        const text = await src.text();
        if (!text.trim()) {
          left.push(`${src.name} is empty`);
          continue;
        }
        if (kind === "sct") {
          const r = parseSectorFile(text);
          if (!r.waypoints.length && !r.airports.length && !r.runways.length) {
            left.push(`${src.name}: nothing found — is it a valid .sct?`);
            continue;
          }
          got.push({ kind, name: src.name, data: r });
        } else {
          const r = parseESE(text);
          if (eseEmpty(r)) {
            left.push(`${src.name}: nothing found — is it a valid .ese?`);
            continue;
          }
          got.push({ kind, name: src.name, data: r });
        }
      } catch (err: any) {
        left.push(`${src.name} could not be read (${err?.message || err})`);
      }
    }
    if (!got.length) {
      toast(esc(left.join(" · ")) || "Nothing to load", "warn");
      return settled(false);
    }
    // Among the files of one load the first one wins a name, a runway, a
    // position, and a picker lists files in an order of its own. With data
    // loaded, the files are taken in the order they were loaded in: a file
    // the loaded list names takes that place; one it does not name can stand
    // for an entry no picked file is named after ("earlier data", pasted
    // text, another file name) when it holds what that entry brought
    // (navMerge: the order to take a batch in). Files that are new follow as
    // picked. With nothing loaded: as picked.
    const loadedSct = listOf(navMeta?.sctFiles);
    const loadedEse = listOf(navMeta?.eseFiles);
    const of = (kind: NavKind) => got.filter((g) => g.kind === kind);
    const taken = (l: NavFile[], t: { order: number[]; stands: number[] }) =>
      t.order.map((i, j) => ({ ...l[i], stands: t.stands[j] }));
    const sct0 = of("sct");
    const ese0 = of("ese");
    const sct = sctLoaded
      ? taken(
          sct0,
          sctTake({ waypoints, airports, runways }, navMeta?.sctFiles, navMeta?.sctParts, sct0),
        )
      : sct0;
    const ese = eseLoaded
      ? taken(
          ese0,
          eseTake(
            { positions, stars, copx, gates, firBounds: firBounds || {} },
            navMeta?.eseFiles,
            navMeta?.eseParts,
            ese0,
          ),
        )
      : ese0;
    const inWay = [sct.length && sctLoaded ? "Sector" : "", ese.length && eseLoaded ? "ESE" : ""]
      .filter(Boolean)
      .join(" and ");
    // Nothing of that kind loaded: there is nothing to ask.
    if (!inWay) {
      applyNav("replace", sct, ese, left);
      return settled(true);
    }

    const m = planNav("merge", sct, ese);
    const r = planNav("replace", sct, ese);
    const rows: NavAsk["rows"] = [];
    if (m.sct && r.sct) {
      const a = m.sct.stats,
        b = r.sct.stats;
      rows.push(
        {
          label: "WAYPOINTS",
          now: waypoints.length,
          merge: a.waypoints.total,
          replace: b.waypoints.total,
        },
        {
          label: "AIRPORTS",
          now: airports.length,
          merge: a.airports.total,
          replace: b.airports.total,
        },
        {
          label: "RUNWAYS",
          now: runways.length,
          merge: a.runways.total,
          replace: b.runways.total,
        },
      );
    }
    if (m.ese && r.ese) {
      const a = m.ese.stats,
        b = r.ese.stats;
      rows.push(
        {
          label: "POSITIONS",
          now: positions.length,
          merge: a.positions.total,
          replace: b.positions.total,
        },
        { label: "STARS", now: stars.length, merge: a.stars.total, replace: b.stars.total },
        { label: "COPX", now: copx.length, merge: a.copx.total, replace: b.copx.total },
        { label: "GATES", now: gates.length, merge: a.gates.total, replace: b.gates.total },
        {
          label: "FIR OUTLINES",
          now: a.firs.before,
          merge: a.firs.total,
          replace: b.firs.total,
        },
      );
    }
    const notes: string[] = [];
    // What REPLACE would change of what is loaded now — counted from its plan,
    // so that what the notes say about it is never a promise.
    const sctAfter = r.sct ? sctChanged({ waypoints, airports, runways }, r.sct.data) : null;
    const eseAfter = r.ese
      ? eseChanged({ positions, stars, copx, gates, firBounds: firBounds || {} }, r.ese.data)
      : null;
    const shown = (l: string[], n = 6) =>
      `${l.slice(0, n).join(", ")}${l.length > n ? `, and ${l.length - n} more` : ""}`;
    const is = (n: number) => (n === 1 ? "is" : "are");
    const one = got.length === 1;
    const these = one ? "this file" : "these files";
    const sctFiles = sct.length === 1 ? "file" : "files";

    // ESE data stored before 7.12.0 lacks what the readers go by since, and a
    // merge would make them take the mix for new data: it can only be replaced.
    const stale =
      ese.length > 0 && eseLoaded && oldEse({ copx, firBounds: firBounds || {} }, navMeta?.eseGen);
    if (stale)
      notes.push(
        `${
          stale === "copx"
            ? "The loaded ESE data was stored by a version of the app before 7.12.0: its COPX carry no climb levels."
            : "No loaded FIR line carries a sector number, as in ESE data stored by a version of the app before 7.12.0."
        } New data cannot be merged into it without mixing the two, so MERGE is off. REPLACE with every .ese you want loaded, picked together.${
          sct.length && sctLoaded
            ? ` To merge the sector ${sctFiles}, load ${sct.length === 1 ? "it" : "them"} on ${sct.length === 1 ? "its" : "their"} own.`
            : ""
        }`,
      );

    // Where the new files and the loaded data give one name two places.
    const clash = m.sct ? namedFirst(m.sct.stats.elsewhere) : [];
    if (clash.length) {
      // What it costs: the new files' own procedures through those names.
      const through = m.ese
        ? starsThrough(m.ese.data.stars.slice(m.ese.stats.stars.before), clash)
        : { count: 0, airports: [] };
      notes.push(
        `${plural(clash.length, "fix name")} ${is(clash.length)} at another place in the new ${sctFiles} (${shown(clash)}). MERGE keeps the loaded fix of a name, whatever its type; a sector file does the same within itself for procedure points such as 20LOC, which repeat from airport to airport. ${
          through.count
            ? `${plural(through.count, "new STAR")} (${shown(through.airports)}) ${through.count === 1 ? "runs" : "run"} through such a name and ${stale ? "would" : "will"} follow the loaded place.`
            : `Procedures of the new package that run through such a name ${stale ? "would" : "will"} follow the loaded place.`
        } The package loaded first wins: load first the one whose procedures matter most.`,
      );
    }
    const aptClash = m.sct ? m.sct.stats.airportsElsewhere : [];
    if (aptClash.length)
      notes.push(
        `${plural(aptClash.length, "airport")} ${is(aptClash.length)} at another place in the new ${sctFiles} (${shown(aptClash)}): MERGE keeps the loaded one.`,
      );
    const rwys = m.sct ? m.sct.stats.runwaysChanged : [];
    const poss = m.ese ? m.ese.stats.positionsChanged : [];
    if (rwys.length || poss.length) {
      const n = rwys.length + poss.length;
      // of these, the ones a REPLACE would leave with other details than now
      const k =
        rwys.filter((x) => sctAfter?.runways.has(x)).length +
        poss.filter((x) => eseAfter?.positions.has(x)).length;
      notes.push(
        `${[
          rwys.length ? `${plural(rwys.length, "runway")} (${shown(rwys, 3)})` : "",
          poss.length ? `${plural(poss.length, "position")} (${shown(poss, 3)})` : "",
        ]
          .filter(Boolean)
          .join(
            " and ",
          )} ${is(n)} loaded with other details than in the new ${one ? "file" : "files"}: MERGE keeps the loaded ${n === 1 ? "one" : "ones"}. ${
          k === n
            ? `REPLACE takes the new ${n === 1 ? "one" : "ones"}.`
            : k === 0
              ? `REPLACE would leave ${n === 1 ? "it as it is" : "them as they are"} too.`
              : `After REPLACE, ${k} of them would have other details than now.`
        }`,
      );
    }
    // Where the new files disagree among themselves (a REPLACE meets the
    // same) — and, for the ones that are loaded now, whether a REPLACE in the
    // order listed leaves them where they are: counted, not promised.
    const among = r.sct ? namedFirst(r.sct.stats.between) : [];
    const aptAmong = r.sct ? r.sct.stats.airportsBetween : [];
    if (among.length || aptAmong.length) {
      const upper = (l: any[]) => new Set(l.map((x: any) => String(x?.name ?? "").toUpperCase()));
      const lw = upper(waypoints);
      const la = upper(airports);
      const held = among.filter((n) => lw.has(n)).length + aptAmong.filter((n) => la.has(n)).length;
      // of the ones that are loaded, those REPLACE would not leave as they are
      const moving = [
        ...among.filter((n) => sctAfter?.fixes.has(n)),
        ...aptAmong.filter((n) => sctAfter?.airports.has(n)),
      ];
      const all = held === among.length + aptAmong.length;
      notes.push(
        `${[
          among.length ? `${plural(among.length, "fix name")} (${shown(among)})` : "",
          aptAmong.length ? `${plural(aptAmong.length, "airport")} (${shown(aptAmong)})` : "",
        ]
          .filter(Boolean)
          .join(
            " and ",
          )} ${is(among.length + aptAmong.length)} at different places within the new files: of the new files, the first one listed that has the name wins.${
          !held
            ? ""
            : moving.length
              ? `${
                  among.length + aptAmong.length === 1
                    ? " After REPLACE it would not be where it is loaded now."
                    : ` After REPLACE, ${moving.length} of them would not be where ${moving.length === 1 ? "it is" : "they are"} loaded now (${shown(moving)}).`
                } To choose which file wins a name, REPLACE with that file on its own, then MERGE the others.`
              : all
                ? ` After REPLACE ${held === 1 ? "it is" : "each of them is"} still where it is loaded now.`
                : held === 1
                  ? " After REPLACE the one of them that is loaded now stays where it is."
                  : " After REPLACE those of them that are loaded now stay where they are."
        }`,
      );
    }
    const joined = m.ese && !stale ? m.ese.stats.firs.joined : [];
    if (joined.length)
      notes.push(
        `${shown(joined, 8)} ${is(joined.length)} outlined in both. MERGE keeps both outlines: a point is inside the FIR when either file puts it inside.`,
      );
    // A file of a name that is already loaded (as that kind) is most likely a newer copy.
    const again = [...sct, ...ese]
      .filter(
        (g) => g.name !== PASTED && (g.kind === "sct" ? loadedSct : loadedEse).includes(g.name),
      )
      .map((g) => g.name);
    // (a FIR outlined for the first time shows in its row; one that grew is in `joined`)
    const nothingNew = rows.every((x) => x.merge === x.now) && !joined.length;
    const differs = clash.length + aptClash.length + rwys.length + poss.length;
    // (at the loaded place, yet not the loaded entry letter for letter)
    const altered = m.sct ? m.sct.stats.altered.length : 0;
    const version = one ? "this file's" : "these files'";
    if (nothingNew && !stale)
      notes.push(
        differs
          ? `MERGE would add nothing: every entry of ${these} is loaded already under its name, though not every one with the same details (see above). REPLACE takes ${version} version.`
          : altered
            ? `MERGE would add nothing: every entry of ${these} is loaded already under its name, ${altered} of them with a small difference (the type, or a place less than 0.05 NM away). REPLACE takes ${version} version.`
            : `Everything in ${these} is already loaded: MERGE would change nothing.`,
      );
    const refresh = "To refresh a package, pick every file you want loaded together and REPLACE.";
    if (again.length && !stale)
      notes.push(
        nothingNew
          ? `${shown(again, 4)} ${is(again.length)} in the loaded list already. ${refresh}`
          : `${shown(again, 4)} ${is(again.length)} in the loaded list already. MERGE adds what ${again.length === 1 ? "this copy has" : "these copies have"} new and keeps everything of the old ${again.length === 1 ? "one" : "ones"}, entries withdrawn since included. ${refresh}`,
      );
    const noMerge = stale
      ? stale === "copx"
        ? "The loaded ESE data is from before 7.12.0: it can only be replaced"
        : "No loaded FIR line carries a sector number: the ESE data can only be replaced"
      : nothingNew
        ? "Nothing to add: MERGE would change nothing"
        : undefined;

    // What REPLACE takes away besides: loaded files that are not among the ones picked.
    const dropped = (loaded: string[], picked: NavFile[]) =>
      (loaded.length ? loaded : [EARLIER]).filter(
        (n) => n === PASTED || n === EARLIER || !picked.some((g) => g.name === n),
      );
    const drops = [
      ...new Set([
        ...(sct.length && sctLoaded ? dropped(loadedSct, sct) : []),
        ...(ese.length && eseLoaded ? dropped(loadedEse, ese) : []),
      ]),
    ];

    // Will it fit? The stored size is known exactly; the room is the webview's.
    const usage = storageUsage();
    const stored = (ks: string[]) => ks.reduce((n, k) => n + (storage.raw(k) || "").length, 0);
    const sizeOf = (d: object) => Object.values(d).reduce((n: number, v) => n + storedChars(v), 0);
    const after = (p: ReturnType<typeof planNav>) =>
      usage.total +
      (p.sct ? sizeOf(p.sct.data) - stored(SCT_KEYS) : 0) +
      (p.ese ? sizeOf(p.ese.data) - stored(ESE_KEYS) : 0);
    const kb = (n: number) => Math.round(n / 1024);
    const am = after(m),
      ar = after(r);
    const room = "the roughly 5 MB its storage takes";
    const lost =
      "STORAGE FULL would follow and the load would not be kept: after a restart the navdata would be what is loaded now";
    const caution = navKeptApart()
      ? undefined
      : noMerge
        ? ar > STORAGE_CHARS
          ? `After REPLACE the app would hold about ${kb(ar)} KB, more than ${room}: ${lost}. Free space first — scenarios you no longer need, REWIND history.`
          : undefined
        : am <= STORAGE_CHARS
          ? undefined
          : ar > STORAGE_CHARS
            ? `Either way the app would hold more than ${room} (about ${kb(am)} KB after MERGE, ${kb(ar)} KB after REPLACE): ${lost}. Free space first — scenarios you no longer need, REWIND history.`
            : `After MERGE the app would hold about ${kb(am)} KB, more than ${room}: ${lost}. REPLACE fits (about ${kb(ar)} KB), or free space first.`;

    return {
      done: new Promise<boolean>((done) =>
        onAskNav({
          what: `${inWay} data`,
          files: [...sct, ...ese].map((g) => ({
            name: g.name,
            holds: g.kind === "sct" ? sctHolds(g.data) : eseHolds(g.data),
          })),
          rows,
          notes,
          drops: drops.length ? shown(drops, 6) : undefined,
          left,
          caution,
          noMerge,
          onMerge: () => {
            applyNav("merge", sct, ese, left, m);
            done(true);
          },
          onReplace: () => {
            applyNav("replace", sct, ese, left, r);
            done(true);
          },
          onCancel: () => done(false),
        } satisfies NavAsk),
      ),
    };
  }
  async function loadRamp(files: File[]) {
    let airportCount = 0,
      configCount = 0,
      failCount = 0;
    await Promise.all(
      files.map(async (file) => {
        try {
          const json = await readJsonFile(file);
          const parsed = parseRampAgent(json);
          if (parsed.kind === "config") {
            onLoadRampConfig(parsed);
            configCount++;
          } else {
            onLoadRampAgent(parsed);
            airportCount++;
          }
        } catch {
          failCount++;
        }
      }),
    );
    const parts = [];
    if (airportCount) parts.push(`${airportCount} airport${airportCount !== 1 ? "s" : ""}`);
    if (configCount) parts.push("config.json");
    if (failCount) parts.push(`${failCount} failed`);
    toast(
      "RampAgent: " + (parts.join(" · ") || "nothing loaded"),
      failCount && !airportCount ? "err" : "ok",
    );
  }
  /** EuroScope's AircraftPerformance.txt: kept parsed, for EXPORT's speed block (perf.ts). */
  async function loadPerf(files: File[]) {
    const file = files[0];
    if (!file) return;
    try {
      const table = parsePerformance(await readTextFile(file));
      const types = Object.keys(table).length;
      if (!types) {
        toast(
          `<b>${esc(file.name)}</b> holds no PERFAC / PERFLINE blocks — is it AircraftPerformance.txt?`,
          "warn",
        );
        return;
      }
      onLoadPerf({ at: Date.now(), name: file.name, table });
      toast(`<b>${esc(file.name)}</b> — performance of ${plural(types, "aircraft type")}`, "ok");
    } catch (err: any) {
      toast(`${esc(file.name)} could not be read (${esc(err?.message || err)})`, "err");
    }
  }
  async function importNavBundle(e: any) {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = "";
    try {
      const bundle = await readJsonFile(file);
      const wrong = wrongKindMessage(bundle, "navdata");
      if (wrong) return toast(wrong, "warn");
      onImportBundle(bundle);
      toast(`Navdata imported${bundle.airac ? ` (AIRAC ${bundle.airac})` : ""}`, "ok");
    } catch (err: any) {
      toast("Import failed: " + (err.message || err), "err");
    }
  }
  function exportBundle() {
    downloadJsonBundle("navdata.json", {
      kind: "sweatbox-navdata",
      version: 1,
      airac: airac || "",
      exportedAt: new Date().toISOString(),
      navMeta,
      waypoints,
      airports,
      positions,
      runways,
      stars,
      copx,
      firBounds,
      gates,
    });
    toast("Exported <b class='font-mono'>navdata.json</b>", "ok");
  }

  const hasNav = waypoints.length > 0 || positions.length > 0;
  const tab = (id: Explorer, label: string, n: number) => (
    <Latch on={explorer === id} onClick={() => setExplorer(id)}>
      {label} <b className="font-mono">{n}</b>
    </Latch>
  );

  return (
    <div className="p-4 flex flex-col gap-3.5">
      {/* ===== AIRAC + bundle ===== */}
      <div className="flex items-center gap-3 flex-wrap bg-panel border border-bd1 rounded-xl px-3.5 py-2.5">
        <span className="text-[9.5px] font-bold tracking-[0.1em] text-tx8">AIRAC</span>
        <input
          value={airacInput}
          onChange={(e) => setAiracInput(e.target.value)}
          onBlur={() => onSetAirac(airacInput.trim())}
          onKeyDown={(e: any) => e.key === "Enter" && e.target.blur()}
          placeholder="2511"
          className="w-[86px] bg-inset border border-bd3 rounded-md px-2 py-1.5 font-mono text-[12px] text-tx1 outline-none focus:border-cy-fg"
        />
        <span className="text-[10.5px] text-tx7">tags this navdata everywhere it's used</span>
        <span className="flex-1" />
        <DeckKey
          size="sm"
          onClick={exportBundle}
          disabled={!hasNav}
          title="Save all parsed navdata as one navdata.json"
        >
          <Icon name="download" size={12} />
          EXPORT NAVDATA
        </DeckKey>
        <DeckKey
          size="sm"
          tone="cy"
          onClick={() => bundleRef.current?.click()}
          title="Load a previously exported navdata.json"
        >
          <Icon name="upload" size={12} />
          IMPORT NAVDATA
        </DeckKey>
        <input
          ref={bundleRef}
          type="file"
          accept=".json,application/json"
          className="hidden"
          onChange={importNavBundle}
        />
      </div>

      {/* ===== sources ===== */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-3">
        <SourceCard
          title="Sector file (.sct)"
          hint="FIXES · VOR · NDB · AIRPORT · RUNWAY — drop one or several files here"
          accept=".sct,.ese,.txt,text/plain"
          loadLabel="LOAD .SCT"
          multiple
          loaded={sctLoaded}
          summary={`${waypoints.length} wpts · ${airports.length} apt · ${runways.length} rwy`}
          parsedAt={fmtTs(navMeta?.sctAt)}
          files={sctLoaded && listOf(navMeta?.sctFiles).join(" + ")}
          onFile={(f: File[]) => loadNav("sct", f)}
          onPaste={(t: string) => loadNav("sct", [], t)}
          onClear={onResetSct}
          pastePlaceholder={"[FIXES]\nMOPIL N050.13.53.000 E004.07.49.000"}
        />
        <SourceCard
          title="ESE file (.ese)"
          hint="POSITIONS · SIDSSTARS · COPX · gates — drop one or several files here"
          accept=".ese,.sct,.txt,text/plain"
          loadLabel="LOAD .ESE"
          multiple
          loaded={eseLoaded}
          summary={`${positions.length} pos · ${stars.length} STARs · ${copx.length} COPX · ${gates.length} gates`}
          parsedAt={fmtTs(navMeta?.eseAt)}
          files={eseLoaded && listOf(navMeta?.eseFiles).join(" + ")}
          onFile={(f: File[]) => loadNav("ese", f)}
          onPaste={(t: string) => loadNav("ese", [], t)}
          onClear={onResetEse}
          pastePlaceholder={"[POSITIONS]\nLFPG_TWR:..."}
        />
      </div>

      <SourceCard
        title="RampAgent stands (optional)"
        hint="vaCC France JSON — config.json gives wingspans, per-airport files give stands. Drop several at once."
        accept=".json,application/json"
        loadLabel="LOAD RAMPAGENT"
        multiple
        loaded={rampAirports.length > 0 || !!rampConfig}
        summary={`${rampAirports.length} airport${rampAirports.length !== 1 ? "s" : ""}${
          rampConfig
            ? ` · config (${Object.keys(rampConfig.aircraftWingspans || {}).length} types)`
            : ""
        }`}
        onFile={loadRamp}
        onClear={onResetRampAgent}
      />
      {!rampConfig && rampAirports.length > 0 && (
        <div className="flex items-center gap-2 text-[11px] text-am-fg bg-am-bg border border-am-bd rounded-lg px-3 py-2">
          <Icon name="alert" size={13} />
          Airports loaded but no <span className="font-mono">config.json</span> — wingspan checks
          fall back to WTC values.
        </div>
      )}
      <SourceCard
        title="Aircraft performance (optional)"
        hint="EuroScope's AircraftPerformance.txt — EXPORT then writes the performance of every type the scenario flies and files each flight's cruise TAS. Drop the file here."
        accept=".txt,text/plain"
        loadLabel="LOAD PERFORMANCE"
        loadTone={null}
        loaded={!!perf?.table}
        summary={`${plural(Object.keys(perf?.table || {}).length, "type")} · ${perf?.name || ""}`}
        parsedAt={fmtTs(perf?.at)}
        onFile={loadPerf}
        onClear={onResetPerf}
      />

      {/* ===== counts ===== */}
      <div className="grid grid-cols-4 lg:grid-cols-8 gap-2">
        <CountCard label="WAYPOINTS" value={waypoints.length} on={waypoints.length > 0} />
        <CountCard label="AIRPORTS" value={airports.length} on={airports.length > 0} />
        <CountCard label="RUNWAYS" value={runways.length} on={runways.length > 0} />
        <CountCard label="POSITIONS" value={positions.length} on={positions.length > 0} />
        <CountCard label="STARS" value={stars.length} on={stars.length > 0} />
        <CountCard label="COPX" value={copx.length} on={copx.length > 0} />
        <CountCard label="GATES" value={gates.length} on={gates.length > 0} />
        <CountCard
          label="RAMP"
          value={rampAirports.length || (rampConfig ? "cfg" : 0)}
          on={!!rampConfig || rampAirports.length > 0}
        />
      </div>

      {/* ===== data explorer ===== */}
      <div className="bg-panel border border-bd1 rounded-xl overflow-hidden">
        <div className="flex items-center gap-1.5 px-3 py-2 border-b border-bd1 bg-inset flex-wrap">
          {tab("waypoints", "WAYPOINTS", waypoints.length)}
          {tab("gates", "GATES", gates.length)}
          {tab("stars", "STARS", stars.length)}
          {tab("ramp", "RAMP", rampAirports.length)}
          <span className="flex-1" />
          <div className="relative">
            <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-tx8 pointer-events-none">
              <Icon name="search" size={13} />
            </span>
            <input
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder="Filter…"
              className="w-[190px] bg-inset border border-bd3 rounded-md pl-8 pr-2.5 py-1.5 font-mono text-[11.5px] text-tx2 outline-none focus:border-cy-fg"
            />
          </div>
        </div>

        <div className="max-h-[300px] overflow-auto">
          <table className="w-full font-mono text-[11.5px]">
            <thead className="sticky top-0 bg-thead text-tx7">
              <tr className="text-[9.5px] tracking-[0.1em]">
                {explorer === "waypoints" && (
                  <>
                    <th className="text-left px-3 py-2">NAME</th>
                    <th className="text-left px-3 py-2">TYPE</th>
                    <th className="text-right px-3 py-2">LAT</th>
                    <th className="text-right px-3 py-2">LON</th>
                  </>
                )}
                {explorer === "gates" && (
                  <>
                    <th className="text-left px-3 py-2">ICAO</th>
                    <th className="text-left px-3 py-2">STAND</th>
                    <th className="text-right px-3 py-2">LAT</th>
                    <th className="text-right px-3 py-2">LON</th>
                  </>
                )}
                {explorer === "stars" && (
                  <>
                    <th className="text-left px-3 py-2">AIRPORT</th>
                    <th className="text-left px-3 py-2">RUNWAY</th>
                    <th className="text-left px-3 py-2">NAME</th>
                    <th className="text-left px-3 py-2">ENTRY FIX</th>
                  </>
                )}
                {explorer === "ramp" && (
                  <>
                    <th className="text-left px-3 py-2">ICAO</th>
                    <th className="text-right px-3 py-2">STANDS</th>
                    <th className="text-right px-3 py-2">WITH WINGSPAN</th>
                    <th className="text-right px-3 py-2">CODE F</th>
                  </>
                )}
              </tr>
            </thead>
            <tbody>
              {rows.map((r: any, i: number) => (
                <tr key={i} className={`border-t border-rowdiv ${i % 2 ? "bg-inset/50" : ""}`}>
                  {explorer === "waypoints" && (
                    <>
                      <td className="px-3 py-1.5 text-tx1 font-semibold">{r.name}</td>
                      <td className="px-3 py-1.5 text-tx7">{r.type}</td>
                      <td className="px-3 py-1.5 text-tx4 text-right">{r.lat.toFixed(5)}</td>
                      <td className="px-3 py-1.5 text-tx4 text-right">{r.lon.toFixed(5)}</td>
                    </>
                  )}
                  {explorer === "gates" && (
                    <>
                      <td className="px-3 py-1.5 text-cy-fg font-semibold">{r.icao}</td>
                      <td className="px-3 py-1.5 text-tx1">{r.label}</td>
                      <td className="px-3 py-1.5 text-tx4 text-right">{r.lat.toFixed(5)}</td>
                      <td className="px-3 py-1.5 text-tx4 text-right">{r.lon.toFixed(5)}</td>
                    </>
                  )}
                  {explorer === "stars" && (
                    <>
                      <td className="px-3 py-1.5 text-tx2">{r.airport}</td>
                      <td className="px-3 py-1.5 text-tx4">{r.runway}</td>
                      <td className="px-3 py-1.5 text-cy-fg">{r.name}</td>
                      <td className="px-3 py-1.5 text-gn-fg">{r.iaf}</td>
                    </>
                  )}
                  {explorer === "ramp" && (
                    <>
                      <td className="px-3 py-1.5 text-cy-fg font-semibold">{r}</td>
                      <td className="px-3 py-1.5 text-tx2 text-right">
                        {rampAgent[r].stands.length}
                      </td>
                      <td className="px-3 py-1.5 text-tx4 text-right">
                        {rampAgent[r].stands.filter((s: any) => s.wingspan !== null).length}
                      </td>
                      <td className="px-3 py-1.5 text-tx4 text-right">
                        {rampAgent[r].stands.filter((s: any) => s.code && s.code.includes("F"))
                          .length || "—"}
                      </td>
                    </>
                  )}
                </tr>
              ))}
              {!rows.length && (
                <tr>
                  <td colSpan={4} className="px-3 py-8 text-center text-tx7 text-[12px]">
                    {filter ? "No matches" : "Nothing loaded yet — drop a file above"}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
