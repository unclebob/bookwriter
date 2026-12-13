import { Transaction, type EditorState } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { changedSpan } from "../ui/commands";

/** Replace the document with the shortest change. History records it when asked. */
export function writeChange(view: EditorView, next: string, keepHistory: boolean): void {
  view.dispatch({
    changes: changedSpan(view.state.doc.toString(), next),
    annotations: Transaction.addToHistory.of(keepHistory),
  });
}

export function replaceState(state: EditorState, next: string): EditorState {
  return state.update({
    changes: changedSpan(state.doc.toString(), next),
    annotations: Transaction.addToHistory.of(true),
  }).state;
}
