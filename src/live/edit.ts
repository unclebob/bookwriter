import { Transaction, type EditorState, type StateEffect } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { changedSpan } from "../ui/commands";

/** Replace the document with the shortest change. History records it when asked. */
export function writeChange(view: EditorView, next: string, keepHistory: boolean, effect?: StateEffect<unknown>): void {
  view.dispatch(editTransaction(view.state.doc.toString(), next, keepHistory, effect));
}

export function replaceState(state: EditorState, next: string, effect?: StateEffect<unknown>): EditorState {
  return state.update(editTransaction(state.doc.toString(), next, true, effect)).state;
}

function editTransaction(before: string, after: string, keepHistory: boolean, effect?: StateEffect<unknown>) {
  return {
    changes: changedSpan(before, after),
    effects: effect === undefined ? [] : [effect],
    annotations: Transaction.addToHistory.of(keepHistory),
  };
}
