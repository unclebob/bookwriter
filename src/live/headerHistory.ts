import { invertedEffects } from "@codemirror/commands";
import { StateEffect, StateField, Transaction, type Extension } from "@codemirror/state";
import { EditorView, type ViewUpdate } from "@codemirror/view";
import type { Header } from "../internals/model";
import { copyHeader } from "./frontmatter";

export type HeaderSnapshot = { id: string; before: Header; after: Header };

/** One undoable frontmatter change. The document change, if any, rides in the same transaction. */
export const replaceHeader = StateEffect.define<HeaderSnapshot>({
  map(value) {
    return value;
  },
});

const shownHeader = StateField.define<HeaderSnapshot | null>({
  create() {
    return null;
  },
  update(value, tr) {
    return headerAfter(value, tr);
  },
});

function headerAfter(value: HeaderSnapshot | null, tr: { effects: ReadonlyArray<StateEffect<unknown>> }): HeaderSnapshot | null {
  let next = value;
  for (const effect of tr.effects) {
    if (effect.is(replaceHeader)) next = effect.value;
  }
  return next;
}

/** Undo and redo of a landed frontmatter edit. Pair this with `history()`. */
export function headerHistory(apply: (id: string, header: Header) => void): Extension {
  return [
    shownHeader,
    invertedEffects.of((tr) => invertHeaderEffects(tr)),
    EditorView.updateListener.of((update) => {
      const restored = restoredHeader(update);
      if (restored) apply(restored.id, copyHeader(restored.header));
    }),
  ];
}

function invertHeaderEffects(tr: { effects: ReadonlyArray<StateEffect<unknown>> }): Array<StateEffect<HeaderSnapshot>> {
  const effects: Array<StateEffect<HeaderSnapshot>> = [];
  for (const effect of tr.effects) {
    if (!effect.is(replaceHeader)) continue;
    effects.push(replaceHeader.of(swapped(effect.value)));
  }
  return effects;
}

function swapped(value: HeaderSnapshot): HeaderSnapshot {
  return { id: value.id, before: value.after, after: value.before };
}

function restoredHeader(update: ViewUpdate): { id: string; header: Header } | null {
  if (!historyMotion(update)) return null;
  const next = update.state.field(shownHeader);
  if (!next) return null;
  if (next === update.startState.field(shownHeader)) return null;
  return { id: next.id, header: next.after };
}

function historyMotion(update: ViewUpdate): boolean {
  return update.transactions.some((tr) => {
    const event = tr.annotation(Transaction.userEvent);
    return event === "undo" || event === "redo";
  });
}
