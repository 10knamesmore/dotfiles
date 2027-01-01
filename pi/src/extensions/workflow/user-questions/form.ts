import { getSelectListTheme, type KeybindingsManager, type Theme } from "@earendil-works/pi-coding-agent";
import {
  Editor,
  Key,
  matchesKey,
  type Component,
  type Focusable,
  type TUI,
  type TuiMouseEvent,
  type TuiMouseEventResult,
} from "@earendil-works/pi-tui";
import { sanitizeQuestionDisplay as display } from "./display.ts";
import { FormLayout, FormRows } from "./layout.ts";
import type { AskUserQuestionsParams, UserQuestion, UserQuestionOption } from "./schema.ts";

export type UserQuestionAnswer = {
  id: string;
  value: string;
  note?: string;
} & ({ source: "option"; label: string } | { source: "custom"; label?: never });

export type UserQuestionInteractionResult =
  { cancelled: true; answers: [] } | { cancelled: false; answers: UserQuestionAnswer[] };

type Field = "answer" | "note";

interface Page {
  question: UserQuestion;
  answer?: UserQuestionOption | string;
  note?: string;
  drafts: Partial<Record<Field, Editor>>;
}

function submittedAnswers(pages: Page[]): UserQuestionAnswer[] {
  return pages.flatMap<UserQuestionAnswer>(({ question, answer, note }) => {
    if (answer === undefined) {
      return [];
    }
    const fields = { id: question.id, ...(note !== undefined && { note }) };
    return typeof answer === "string"
      ? [{ ...fields, source: "custom", value: answer }]
      : [{ ...fields, source: "option", value: answer.value, label: answer.label }];
  });
}

export class UserQuestionsComponent implements Component, Focusable {
  readonly capturesViewportInput = true;
  private readonly title: string;
  private readonly pages: Page[];
  private readonly layout: FormLayout;
  private index = 0;
  private option = 0;
  private field?: Field;
  private hasFocus = false;
  private completed = false;
  private follow = false;
  private cached?: { width: number; height: number; lines: string[] };

  constructor(
    private readonly tui: TUI,
    private readonly theme: Theme,
    private readonly keys: KeybindingsManager,
    params: AskUserQuestionsParams,
    private readonly done: (result: UserQuestionInteractionResult) => void,
    private readonly signal?: AbortSignal,
  ) {
    this.title = params.async ? "Questions · Async" : "Questions";
    this.pages = params.questions.map((question) => ({ question, drafts: {} }));
    this.layout = new FormLayout(tui);
    this.goTo(0);
    if (signal?.aborted) {
      this.cancel();
    } else {
      signal?.addEventListener("abort", this.cancel, { once: true });
    }
  }

  private get page(): Page | undefined {
    return this.pages[this.index];
  }

  private get editor(): Editor | undefined {
    return this.field && this.page?.drafts[this.field];
  }

  get focused(): boolean {
    return this.hasFocus;
  }

  set focused(value: boolean) {
    this.hasFocus = value;
    if (this.editor) {
      this.editor.focused = value;
    }
    this.invalidate();
  }

  private readonly cancel = () => this.finish({ cancelled: true, answers: [] });
  private readonly submit = () => this.finish({ cancelled: false, answers: submittedAnswers(this.pages) });

  private finish(result: UserQuestionInteractionResult): void {
    if (this.completed) {
      return;
    }
    this.dispose();
    this.done(result);
  }

  dispose(): void {
    this.completed = true;
    this.signal?.removeEventListener("abort", this.cancel);
    this.layout.dispose();
    this.pages.length = 0;
    this.cached = undefined;
  }

  private leaveEditor(): void {
    if (this.editor) {
      this.editor.focused = false;
    }
    this.field = undefined;
  }

  private edit(field: Field): void {
    const page = this.page;
    if (!page) {
      return;
    }
    this.leaveEditor();
    this.field = field;
    if (field === "answer") {
      this.option = page.question.options?.length ?? 0;
    }
    let editor = page.drafts[field];
    if (!editor) {
      // Per-field editors keep undo history and collapsed pastes with their own draft.
      editor = new Editor(this.tui, {
        borderColor: (text) => this.theme.fg("border", text),
        selectList: getSelectListTheme(),
      });
      let value: string | undefined;
      if (field === "note") {
        value = page.note;
      } else if (typeof page.answer === "string") {
        value = page.answer;
      }
      if (value !== undefined) {
        editor.setText(value);
      }
      page.drafts[field] = editor;
    }
    editor.focused = this.hasFocus;
    this.refresh();
  }

  private discard(): void {
    const { page, field } = this;
    this.leaveEditor();
    if (page && field) {
      delete page.drafts[field];
    }
    this.refresh();
  }

  private clear(): void {
    const page = this.page;
    if (!page) {
      return;
    }
    this.leaveEditor();
    page.answer = undefined;
    page.note = undefined;
    page.drafts = {};
    this.refresh();
  }

  private goTo(index: number): void {
    this.leaveEditor();
    const count = this.pages.length + 1;
    this.index = (index + count) % count;
    this.layout.reset();
    const page = this.page;
    const options = page?.question.options ?? [];
    this.option = 0;
    if (page && !options.length) {
      this.edit("answer");
    } else if (page?.answer !== undefined) {
      this.option = typeof page.answer === "string" ? options.length : options.indexOf(page.answer);
    }
    this.refresh(!!this.editor);
  }

  private choose(index: number): void {
    const page = this.page;
    if (!page) {
      return;
    }
    const option = page.question.options?.[index];
    if (!option) {
      return this.edit("answer");
    }
    page.answer = option;
    this.leaveEditor();
    delete page.drafts.answer;
    this.goTo(this.index + 1);
  }

  private save(delta?: number): void {
    const { page, field, editor } = this;
    if (!page || !field || !editor) {
      return;
    }
    const text = editor.getExpandedText();
    const value = text.trim() ? text : undefined;
    this.leaveEditor();
    delete page.drafts[field];
    if (field === "note") {
      page.note = value;
    } else {
      if (value !== undefined) {
        page.answer = value;
      } else if (typeof page.answer === "string") {
        this.clear();
      }
      delta ??= 1;
    }
    if (delta !== undefined) {
      this.goTo(this.index + delta);
    } else {
      this.refresh();
    }
  }

  private navigate(delta: number): void {
    if (this.editor) {
      this.save(delta);
    } else {
      this.goTo(this.index + delta);
    }
  }

  private scroll(delta: number): void {
    this.layout.scroll(delta);
    this.refresh(false);
  }

  handleInput(data: string): void {
    if (this.completed) {
      return;
    }
    const { keys, page, editor } = this;
    if (matchesKey(data, Key.ctrl("c"))) {
      return this.cancel();
    }
    if (matchesKey(data, Key.ctrl("s"))) {
      return this.submit();
    }
    if (matchesKey(data, Key.escape) || keys.matches(data, "tui.select.cancel")) {
      return editor ? this.discard() : this.cancel();
    }
    if (keys.matches(data, "tui.select.pageUp")) {
      return this.scroll(-this.layout.pageSize);
    }
    if (keys.matches(data, "tui.select.pageDown")) {
      return this.scroll(this.layout.pageSize);
    }
    if (matchesKey(data, Key.shift("tab"))) {
      return this.navigate(-1);
    }
    if (keys.matches(data, "tui.input.tab")) {
      return this.navigate(1);
    }

    const options = page?.question.options ?? [];
    if (editor) {
      if (keys.matches(data, "tui.input.submit")) {
        return this.save();
      }
      if (this.field === "answer" && options.length && matchesKey(data, Key.up) && !editor.getCursor().line) {
        this.option = options.length - 1;
        return this.discard();
      }
      editor.handleInput(data);
      return this.refresh();
    }

    if (matchesKey(data, Key.right)) {
      return this.navigate(1);
    }
    if (matchesKey(data, Key.left)) {
      return this.navigate(-1);
    }
    const up = keys.matches(data, "tui.select.up");
    const down = keys.matches(data, "tui.select.down");
    const confirm = keys.matches(data, "tui.select.confirm");
    if (!page) {
      if (confirm) {
        this.submit();
      } else if (up || down) {
        this.scroll(up ? -1 : 1);
      }
      return;
    }
    if (matchesKey(data, "n")) {
      return this.edit("note");
    }
    if (matchesKey(data, Key.delete) || matchesKey(data, Key.backspace)) {
      return this.clear();
    }
    if (confirm) {
      return this.choose(this.option);
    }
    if (options.length && (up || down)) {
      this.option = Math.max(0, Math.min(options.length, this.option + (up ? -1 : 1)));
      if (this.option === options.length) {
        this.edit("answer");
      } else {
        this.refresh();
      }
    }
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (this.completed || (!this.cached && event.type !== "wheel")) {
      return undefined;
    }
    if (!this.layout.handleMouse(event)) {
      return undefined;
    }
    if (event.type === "press") {
      return { handled: true, render: false };
    }
    if (this.cached) {
      this.refresh(event.type !== "wheel");
    }
    return { handled: true };
  }

  invalidate(): void {
    this.cached = undefined;
    this.editor?.invalidate();
  }

  private refresh(follow = true): void {
    this.follow = follow;
    this.invalidate();
    this.tui.requestRender();
  }

  render(width: number): string[] {
    if (this.completed || width <= 0) {
      return [];
    }
    const height = this.tui.terminal.rows;
    if (this.cached?.width === width && this.cached.height === height) {
      return this.cached.lines;
    }

    const body = new FormRows(width);
    const footer = new FormRows(width);
    const answered = this.pages.filter((page) => page.answer !== undefined).length;
    const total = this.pages.length;
    const tab = (index: number, label: string, saved: boolean) => {
      let fg: "accent" | "success" | "muted" = "muted";
      if (index === this.index) {
        fg = "accent";
      } else if (saved) {
        fg = "success";
      }
      return {
        id: `tab:${index}`,
        text: this.theme.style(` ${saved ? "✓ " : ""}${label} `, {
          fg,
          ...(index === this.index && { bg: "selectedBg" as const, bold: true }),
        }),
        activate: () => {
          if (index !== this.index) {
            this.goTo(index);
          }
        },
      };
    };
    body.bar([
      ...(width >= 40 ? [{ text: this.theme.style(this.title, { fg: "text", bold: true }) }] : []),
      ...this.pages.map((page, i) => tab(i, `Q${i + 1}`, page.answer !== undefined)),
      tab(total, "Review", false),
    ]);
    if (this.page) {
      this.renderQuestion(body, this.page);
    } else {
      this.renderReview(body);
    }

    const count = width >= 24 ? ` · ${answered}/${total}` : "";
    const shortcut = width >= 32 ? this.theme.fg("dim", " Ctrl+S ") : "";
    footer.bar(
      [
        { id: "cancel", text: this.theme.fg("muted", width < 8 ? "×" : "[Cancel]"), activate: this.cancel },
        {
          id: "submit",
          text: shortcut + this.theme.style(width < 8 ? "✓" : `[Submit${count}]`, { fg: "accent", bold: true }),
          activate: this.submit,
        },
      ],
      true,
    );
    const help = this.theme.fg("dim", this.helpText());
    const follow = this.follow || (!!this.cached && !!this.editor);
    const lines = this.layout.render(body, footer, help, follow, () => this.focused && !!this.cached);
    this.follow = false;
    this.cached = { width, height, lines };
    return lines;
  }

  private renderQuestion(body: FormRows, page: Page): void {
    const { theme } = this;
    const { question, answer, note } = page;
    const options = question.options ?? [];
    const action = (id: string, activate: () => void) => ({ id: `${this.index}:${id}`, activate });
    body.wrap(" ", theme.bold(display(question.question)));

    for (const [i, option] of options.entries()) {
      const active = this.option === i && !this.field;
      if (active) {
        body.focusRow = body.rows.length;
      }
      const label = theme.fg(active ? "accent" : "text", display(option.label));
      const description = option.description ? theme.fg("muted", ` — ${display(option.description)}`) : "";
      body.wrap(
        this.marker(active, answer === option),
        label + description,
        action(`option:${i}`, () => this.choose(i)),
      );
    }

    const custom = typeof answer === "string";
    const active = this.option === options.length && this.field !== "note";
    if (active) {
      body.focusRow = body.rows.length;
    }
    const label = options.length ? "Other" : "Answer";
    const placeholder = question.placeholder ?? (options.length ? "Custom answer" : "Type your answer");
    const fieldText = (field: Field, value: string | undefined, hint: string) => {
      const draft = page.drafts[field];
      const changed = draft && draft.getText() !== (value ?? "");
      if (changed) {
        return theme.fg("warning", "Draft · save to include");
      }
      if (this.field === field && value !== undefined) {
        return theme.fg("dim", "Saved");
      }
      return value === undefined ? theme.fg("dim", display(hint)) : display(value);
    };
    body.wrap(
      this.marker(active, custom),
      theme.fg(active ? "accent" : "text", label + "  ") +
        fieldText("answer", custom ? answer : undefined, placeholder),
      action("answer", () => this.edit("answer")),
    );
    if (this.field === "answer" && this.editor) {
      body.editor(this.editor);
    }
    body.wrap(
      "    ",
      theme.fg(this.field === "note" ? "accent" : "muted", "Note   ") +
        fieldText("note", note, "Optional") +
        (note && answer === undefined ? theme.fg("dim", " · sent with an answer") : ""),
      action("note", () => this.edit("note")),
    );
    if (this.field === "note" && this.editor) {
      body.editor(this.editor);
    }

    const control = (label: string, activate: () => void) => ({
      ...action(label, activate),
      text: theme.fg("muted", `[${label}]`),
    });
    body.bar([
      control("Clear answer", () => this.clear()),
      ...(this.field ? [control("Back", () => this.discard())] : []),
      this.field === "note"
        ? control("Save note", () => this.save())
        : control(this.field ? "Save & next" : "Next", () => this.navigate(1)),
    ]);
  }

  private marker(active: boolean, checked: boolean): string {
    return (
      (active ? this.theme.fg("accent", "› ") : "  ") +
      this.theme.fg(checked ? "success" : "dim", checked ? "● " : "○ ")
    );
  }

  private renderReview(body: FormRows): void {
    const { theme } = this;
    for (const [i, { question, answer, note }] of this.pages.entries()) {
      const edit = { id: `edit:${i}`, activate: () => this.goTo(i) };
      body.wrap(
        theme.fg("muted", ` Q${i + 1} `),
        theme.bold(display(question.question)) + theme.fg("accent", " [Edit]"),
        edit,
      );
      const label = typeof answer === "string" ? answer : answer?.label;
      body.wrap("    ↳ ", label === undefined ? theme.fg("dim", "Unanswered") : theme.fg("text", display(label)), edit);
      if (answer !== undefined && note !== undefined) {
        body.wrap("      ", theme.fg("muted", `Note: ${display(note)}`), edit);
      }
    }
  }

  private helpText(): string {
    if (!this.page) {
      return "Enter submit · Tab/←→ navigate · Esc cancel";
    }
    if (this.field) {
      return "Enter save · Esc back · Tab save & navigate · Ctrl+C cancel";
    }
    return "↑↓ move · Enter select · Tab/←→ navigate · n note · Del clear · Esc cancel";
  }
}
