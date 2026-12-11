// NavLoadDialog.tsx — "NAVDATA ALREADY LOADED" (7.15.0). Sector and ESE
// files can be combined, so loading one while data of its kind is loaded is no
// longer silently a replacement: the deck asks. MERGE adds what is new to what
// is loaded, REPLACE drops the loaded data of that kind first (what loading a
// file always did), CANCEL leaves everything as it is.
//
// The table shows both outcomes before anything is touched — the counts come
// from the merge itself (state/navMerge.ts), run on the files just read.
//
// Tones (TONES.md): MERGE is the sibling that loses nothing, so it is the
// preferred one (`cy`) and takes the focus; REPLACE and CANCEL are neutral and
// Escape is CANCEL. When MERGE is off the focus goes to CANCEL, never to
// REPLACE: Enter must not be the one key that drops loaded data. REPLACE is
// not a hold — the question itself is the confirmation, and the dialog names
// the loaded files REPLACE would drop.
import { useEffect, useRef } from "react";
import { Icon } from "../ui/Icon";

export interface NavAsk {
  /** "Sector data" | "ESE data" | "Sector and ESE data" — what is loaded and in the way. */
  what: string;
  /** The files just read, with what each holds. */
  files: { name: string; holds: string }[];
  /** One row per list: loaded now, after MERGE, after REPLACE. */
  rows: { label: string; now: number; merge: number; replace: number }[];
  /** What MERGE does where the files disagree. */
  notes: string[];
  /** Loaded files that are not among the ones picked: REPLACE drops their data. */
  drops?: string;
  /** Files that were left out, and why. */
  left: string[];
  /** Set when the merged data may not fit the app's storage. */
  caution?: string;
  /** Why MERGE is off (shown on the key): nothing to add, or loaded data it cannot join. */
  noMerge?: string;
  onMerge: () => void;
  onReplace: () => void;
  /** CANCEL, Escape. */
  onCancel?: () => void;
}

export function NavLoadDialog({ ask, onClose }: { ask: NavAsk; onClose: () => void }) {
  const mergeRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  // The key that opened the question lets go of the focus at once (Enter must
  // not press it again behind the dialog while the dialog's own key is not
  // focused yet) and gets it back on close, when it is still there.
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    before?.blur();
    return () => {
      if (before && before.isConnected) before.focus();
    };
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Nothing behind the question answers the keyboard while it is open:
      // Tab stays inside, Escape is CANCEL, and the deck's own shortcuts
      // (Ctrl+E …) never see the key. Enter and Space still press the focused
      // key, and the arrow keys scroll the focused text — those are default
      // actions, not listeners.
      e.stopPropagation();
      if (e.key === "Tab") {
        const body = bodyRef.current;
        const stops = [
          // the text is a stop only when there is more of it than the window shows
          ...(body && body.scrollHeight > body.clientHeight ? [body] : []),
          ...[...(boxRef.current?.querySelectorAll("button") || [])].filter(
            (b) => !(b as HTMLButtonElement).disabled,
          ),
        ] as HTMLElement[];
        if (!stops.length) return;
        const i = stops.indexOf(document.activeElement as HTMLElement);
        const next = e.shiftKey
          ? stops[(i <= 0 ? stops.length : i) - 1]
          : stops[(i + 1) % stops.length];
        e.preventDefault();
        next.focus();
        return;
      }
      if (e.key !== "Escape") return;
      e.preventDefault();
      onClose();
      ask.onCancel?.();
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [onClose, ask]);
  useEffect(() => {
    const t = setTimeout(() => (ask.noMerge ? cancelRef : mergeRef).current?.focus(), 120);
    return () => clearTimeout(t);
  }, [ask.noMerge]);

  const n = ask.files.length;
  const these = n === 1 ? "this file" : "these files";
  return (
    // z-220: above the toasts (z-210). The toast of the load just before is
    // still up when the next file asks, and it would sit on the answer keys.
    <div
      className="fixed inset-0 z-[220] flex items-center justify-center bg-[rgb(0_0_0/0.55)] backdrop-blur-[2px] p-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby="dk-navask-title"
      data-nav-ask
    >
      <div
        ref={boxRef}
        className="w-full max-w-[580px] max-h-full flex flex-col bg-panel border border-bd3 rounded-xl shadow-[0_24px_60px_rgb(0_0_0/0.5)] overflow-hidden"
      >
        <div className="flex-none px-4 py-3 border-b border-bd1 bg-inset flex items-center gap-2.5">
          <span
            id="dk-navask-title"
            className="text-[11px] font-extrabold tracking-[0.12em] text-tx6"
          >
            NAVDATA ALREADY LOADED
          </span>
          <span className="text-[10.5px] text-tx7 truncate">
            loading {n} file{n === 1 ? "" : "s"}
          </span>
        </div>
        <div
          ref={bodyRef}
          tabIndex={0}
          role="region"
          aria-label="What MERGE and REPLACE would do"
          className="min-h-0 overflow-auto px-4 py-3.5 flex flex-col gap-3 text-[12px] text-tx3 leading-snug"
          // the region runs edge to edge in a box that clips: its focus ring goes inside
          style={{ outlineOffset: -2, borderRadius: 0 }}
          data-nav-ask-body
        >
          <p>
            {ask.what} {ask.what.includes(" and ") ? "are" : "is"} already loaded. Add {these} to
            it, or load {n === 1 ? "it" : "them"} instead?
          </p>
          <table className="w-full font-mono text-[11px]" data-nav-ask-files>
            <tbody>
              {ask.files.map((f, i) => (
                <tr key={i} className="border-t border-rowdiv align-top">
                  <td className="py-1 pr-3 text-tx1 font-semibold break-all">{f.name}</td>
                  <td className="py-1 text-tx5">{f.holds}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <table className="w-full font-mono text-[11px]" data-nav-ask-rows>
            <thead>
              <tr className="text-[9.5px] tracking-[0.1em] text-tx7">
                <th className="text-left py-1 pr-2 font-bold" />
                <th className="text-right py-1 pr-3 font-bold">LOADED</th>
                <th className="text-right py-1 pr-3 font-bold">AFTER MERGE</th>
                <th className="text-right py-1 font-bold">AFTER REPLACE</th>
              </tr>
            </thead>
            <tbody>
              {ask.rows.map((r) => (
                <tr key={r.label} className="border-t border-rowdiv">
                  <td className="py-1 pr-2 text-tx5">{r.label}</td>
                  <td className="py-1 pr-3 text-right text-tx4 tabular-nums">{r.now}</td>
                  <td className="py-1 pr-3 text-right text-tx1 tabular-nums">
                    {r.merge}
                    <span className="text-tx7"> +{r.merge - r.now}</span>
                  </td>
                  <td className="py-1 text-right text-tx1 tabular-nums">{r.replace}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {ask.notes.map((t, i) => (
            <p key={i} className="text-tx7 text-[11px]" data-nav-ask-note>
              {t}
            </p>
          ))}
          <p className="text-tx7 text-[11px]" data-nav-ask-rule>
            MERGE never moves or removes what is loaded.{" "}
            {ask.drops ? (
              <>
                REPLACE would drop what came from <span className="text-tx4">{ask.drops}</span>.
              </>
            ) : (
              <>REPLACE loads {these} in place of the loaded data.</>
            )}
          </p>
          {ask.left.length > 0 && (
            <p className="text-tx7 text-[11px]" data-nav-ask-left>
              Left out: {ask.left.join(" · ")}
            </p>
          )}
        </div>
        {/* outside the scrolling text: a small window must not hide it */}
        {ask.caution && (
          <p
            className="flex-none flex items-start gap-2 text-[11px] leading-snug text-am-fg bg-am-bg border-t border-am-bd px-4 py-2"
            data-nav-ask-caution
          >
            <span className="flex-none mt-px">
              <Icon name="alert" size={13} />
            </span>
            <span>{ask.caution}</span>
          </p>
        )}
        <div className="flex-none flex items-center gap-2.5 px-4 py-2.5 border-t border-bd1 bg-inset">
          <button
            ref={cancelRef}
            className="dk-key dk-sm"
            onClick={() => {
              onClose();
              ask.onCancel?.();
            }}
            title="Load nothing (Escape)"
          >
            CANCEL
          </button>
          <span className="flex-1" />
          <button
            className="dk-key dk-sm"
            onClick={() => {
              onClose();
              ask.onReplace();
            }}
            title={`Drop the loaded data of this kind, then load ${n === 1 ? "the new file" : "the new files"}`}
          >
            REPLACE
          </button>
          <button
            ref={mergeRef}
            className="dk-key dk-sm dk-tone-cy"
            disabled={!!ask.noMerge}
            onClick={() => {
              onClose();
              ask.onMerge();
            }}
            title={ask.noMerge || "Keep what is loaded and add what is new"}
          >
            MERGE
          </button>
        </div>
      </div>
    </div>
  );
}
