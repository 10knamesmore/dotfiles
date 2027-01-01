import type { Theme } from "@earendil-works/pi-coding-agent";
import type { TUI } from "@earendil-works/pi-tui";
import type { CodeBlockPointer } from "@dotfiles/pi-ui/code-block";
import type { Annotation, Annotations, Quote } from "./draft.ts";
import { AnnotationDialog } from "./dialog.ts";
import { AnnotationPanel, type Position } from "./panel.ts";

export class AnnotationView {
  readonly panel: AnnotationPanel;
  readonly dialog: AnnotationDialog;
  locate?: (note: Annotation) => (() => void) | undefined;
  constructor(
    tui: TUI,
    theme: Theme,
    pointer: CodeBlockPointer,
    readonly draft: Annotations,
  ) {
    this.panel = new AnnotationPanel(tui, theme, pointer, draft, {
      jump: (note, at) => {
        const jump = this.locate?.(note);
        if (jump) {
          jump();
        } else {
          this.dialog.details(note, at);
        }
      },
      edit: (note, at) => this.dialog.edit(note, at, note),
    });
    this.dialog = new AnnotationDialog(tui, theme, pointer, draft, (note) => this.panel.changed(note, "Saved"));
  }
  add(quote: Quote, at: Position, comment: boolean) {
    if (comment) {
      this.dialog.edit(quote, at);
    } else {
      this.panel.changed(this.draft.add(quote), "Quoted");
    }
  }
  dispose() {
    this.dialog.close();
    this.panel.dispose();
  }
}
