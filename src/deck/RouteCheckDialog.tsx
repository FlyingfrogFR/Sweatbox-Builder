// RouteCheckDialog.tsx — "ROUTE PROBLEMS" (7.13.0). Before flights whose
// route check found an error (×) go on the board — from the pool's ADD TO
// BOARD, or drawn by RUN RULES — the deck asks instead of deciding: skip them,
// use them anyway (an invalid plan can be a deliberate exercise), or cancel.
// Warnings (!) never ask; they stay marked in the pool.
//
// Tones (TONES.md): SKIP is the preferred sibling (`cy`), USE ANYWAY and
// CANCEL are neutral, Escape is CANCEL. Nothing here is destructive — the
// pool is untouched whatever is chosen — so there is no HoldKey.
import { useEffect, useRef } from "react";

export interface RouteAsk {
  kind: "board" | "rules";
  /** The flights with a route error that would be used. */
  flagged: { entry: any; first: string }[];
  /** How many flights the action covers in all (board) — for the wording. */
  total: number;
  /** Skipping leaves nothing to add. */
  skipEmpty?: boolean;
  onSkip: () => void;
  onUse: () => void;
}

const SHOW = 8;

export function RouteCheckDialog({ ask, onClose }: { ask: RouteAsk; onClose: () => void }) {
  const skipRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  // Focus goes back where it was (ADD TO BOARD, RUN RULES) when it closes.
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    return () => {
      if (before && before.isConnected) before.focus();
    };
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Tab stays inside the dialog: the deck behind it must not be operable
      // while a question is pending.
      if (e.key === "Tab") {
        const keys = [...(boxRef.current?.querySelectorAll("button") || [])].filter(
          (b) => !(b as HTMLButtonElement).disabled,
        ) as HTMLElement[];
        if (!keys.length) return;
        const i = keys.indexOf(document.activeElement as HTMLElement);
        const next = e.shiftKey
          ? keys[(i <= 0 ? keys.length : i) - 1]
          : keys[(i + 1) % keys.length];
        e.preventDefault();
        next.focus();
        return;
      }
      if (e.key !== "Escape") return;
      e.stopPropagation();
      e.preventDefault();
      onClose();
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [onClose]);
  useEffect(() => {
    const t = setTimeout(() => (ask.skipEmpty ? cancelRef : skipRef).current?.focus(), 120);
    return () => clearTimeout(t);
  }, [ask.skipEmpty]);

  const n = ask.flagged.length;
  const flights = `${n} flight${n === 1 ? "" : "s"}`;
  const lead =
    ask.kind === "board"
      ? `${n === ask.total ? (n === 1 ? "This flight has" : `All ${flights} have`) : `${n} of the ${ask.total} flights have`} a route problem.`
      : `Your rules drew ${flights} whose route has a problem.`;
  const skipHint =
    ask.kind === "board"
      ? "SKIP adds only the others."
      : "SKIP runs the rules again without any flight that has a route problem — others take their place where the pool allows.";

  return (
    <div
      className="fixed inset-0 z-[200] flex items-center justify-center bg-[rgb(0_0_0/0.55)] backdrop-blur-[2px] p-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby="dk-routeask-title"
      data-route-ask={ask.kind}
    >
      <div
        ref={boxRef}
        className="w-full max-w-[540px] bg-panel border border-bd3 rounded-xl shadow-[0_24px_60px_rgb(0_0_0/0.5)] overflow-hidden"
      >
        <div className="px-4 py-3 border-b border-bd1 bg-inset flex items-center gap-2.5">
          <span
            id="dk-routeask-title"
            className="text-[11px] font-extrabold tracking-[0.12em] text-tx6"
          >
            ROUTE PROBLEMS
          </span>
          <span className="text-[10.5px] text-tx7 truncate">
            {ask.kind === "board" ? "adding to the board" : "RUN RULES"}
          </span>
        </div>
        <div className="px-4 py-3.5 flex flex-col gap-3 text-[12px] text-tx3 leading-snug">
          <p>{lead}</p>
          <table className="w-full font-mono text-[11px]">
            <tbody>
              {ask.flagged.slice(0, SHOW).map(({ entry, first }) => (
                <tr key={entry.id || entry.callsign} className="border-t border-rowdiv align-top">
                  <td className="py-1 pr-2 text-tx1 font-semibold whitespace-nowrap">
                    {entry.callsign || "—"}
                  </td>
                  <td className="py-1 pr-2 text-tx5 whitespace-nowrap">
                    {entry.origin || "?"} → {entry.dest || "?"}
                  </td>
                  <td className="py-1 text-am-fg">× {first}</td>
                </tr>
              ))}
              {n > SHOW && (
                <tr className="border-t border-rowdiv">
                  <td colSpan={3} className="py-1 text-tx7">
                    and {n - SHOW} more
                  </td>
                </tr>
              )}
            </tbody>
          </table>
          <p className="text-tx7 text-[11px]">
            {skipHint} USE ANYWAY keeps them — an invalid plan can be the exercise. Open an entry in
            FPLN POOL to see every finding and fix its route. This is an IFPS-style check against
            your sector files, not a Eurocontrol validation.
          </p>
        </div>
        <div className="flex-none flex items-center gap-2.5 px-4 py-2.5 border-t border-bd1 bg-inset">
          <button
            ref={cancelRef}
            className="dk-key dk-sm"
            onClick={onClose}
            title="Do nothing (Escape)"
          >
            CANCEL
          </button>
          <span className="flex-1" />
          <button
            className="dk-key dk-sm"
            onClick={() => {
              onClose();
              ask.onUse();
            }}
            title="Use these flights as they are"
          >
            USE ANYWAY
          </button>
          <button
            ref={skipRef}
            className="dk-key dk-sm dk-tone-cy"
            disabled={!!ask.skipEmpty}
            onClick={() => {
              onClose();
              ask.onSkip();
            }}
            title={
              ask.skipEmpty
                ? "Every one of these flights has a route problem — nothing would be added"
                : "Leave the flights with a route problem out"
            }
          >
            SKIP {n}
          </button>
        </div>
      </div>
    </div>
  );
}
