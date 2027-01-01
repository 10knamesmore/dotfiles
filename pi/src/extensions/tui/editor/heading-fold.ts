import { Container, type TuiMouseEvent } from "@earendil-works/pi-tui";
import { dispatchMouseEvent } from "@earendil-works/pi-tui/dist/tui.js";
import { cursorAction } from "@dotfiles/pi-ui/code-block";
import type { Selectable } from "@dotfiles/pi-ui/selection";

interface Heading extends Selectable {
  readonly closed: boolean;
  toggle(): void;
}

export class HeadingFold extends Container {
  readonly body = new Container();
  private readonly title: Selectable;

  constructor(heading: Heading) {
    super();
    const refresh = () => {
      this.children = heading.closed ? [this.title] : [this.title, this.body];
    };
    this.title = {
      render: (width) => heading.render(width),
      selectionRows: () => heading.selectionRows(),
      invalidate: () => heading.invalidate(),
      handleMouse: (event) =>
        cursorAction(event)?.("heading", () => {
          heading.toggle();
          refresh();
        }),
    };
    refresh();
  }

  override handleMouse(event: TuiMouseEvent) {
    // A nested section or a code block with its own fold gets first choice.
    const child = super.handleMouse(event);
    if (child || !cursorAction(event)) {
      return child;
    }
    return dispatchMouseEvent(this.title, event);
  }
}
