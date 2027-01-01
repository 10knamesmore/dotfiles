import type { FastMode } from "@dotfiles/pi-config";
import type { Theme } from "@earendil-works/pi-coding-agent";
import type { Component, Container, TuiMouseEvent, TuiMouseEventResult } from "@earendil-works/pi-tui";
import type { CodeBlockPointer } from "./code-block.ts";
import type { SelectionSnapshot } from "./selection.ts";
import type { ActionScope, ToolActions } from "./actions.ts";

/** Walk Pi's original messages even when the editor displays a grouped transcript. */
export function messageSource(container: Container & { sourceChat?: Container }): Container {
  return container.sourceChat ?? container;
}

/** Keyboard-selectable work below the input editor or in the footer to its right. */
export interface InputNavigation {
  selectNext(): boolean;
  selectPrevious(): void;
  hasSelection(): boolean;
  openSelection(): boolean;
  clearSelection(): void;
  /** Expand or collapse the selected row when that navigation supports it. */
  setExpanded?(expanded: boolean): boolean;
}

/** UI capabilities offered to other extensions for the current Pi session. */
export interface PromptEditorApi {
  readonly blockPointer: CodeBlockPointer;
  readonly actions: ToolActions;
  getSelection(): SelectionSnapshot | undefined;
  useAgentNavigation(navigation: InputNavigation): void;
  /** Register a footer status by its setStatus key, visited after the below-editor agents. */
  useFooterNavigation(key: string, navigation: InputNavigation): void;
  useMetrics(readMetrics: () => EditorMetrics): void;
  useFastMode(readFastMode: () => FastMode | undefined): void;
  /** Publish the same serialized suffix that message_end appends after Pi created the live cell. */
  registerUserMessagePart(parse: UserMessagePartParser): (suffix: string) => void;
  createReplyBody(options: ReplyBodyOptions): ReplyBodyComponent;
}

/** Recognize one complete trailing part, including its separator. The prefix is parsed again. */
export type UserMessagePartParser = (text: string) => UserMessagePart | undefined;

export interface UserMessagePart {
  start: number;
  markdown(width: number, fullscreen: boolean): string;
}

export interface EditorMetrics {
  sessionMilliseconds: number;
  /** Time since the last fully settled run; absent before a run or while the next prompt is processing. */
  idleMilliseconds?: number;
  apiMilliseconds: number;
  tokensPerSecond?: number;
}

/** The editor requests contributions after all extension factories have registered. */
export const PROMPT_EDITOR_CONFIGURE = "dotfiles:prompt-editor:configure";
/** Tools registered during session_start can miss the initial configuration event. */
export const REQUEST_TOOL_ACTIONS = "dotfiles:prompt-editor:tool-actions";

export interface NeovimIndicator {
  file: string;
  position: string;
  mode?: "v" | "V" | "^V";
  modified: boolean;
}

/** Display-only NeovimIndicator, or undefined when unpaired. */
export const NEOVIM_LOCATION_CHANGED = "dotfiles:neovim:location-changed";
export const NEOVIM_INSERT = "dotfiles:neovim:insert";

export interface ReplyBodyOptions {
  requestRender(): void;
  pasteToEditor(text: string): void;
  /** Return true when the side conversation accepts the follow-up; false keeps the action retryable. */
  sendFollowUp(text: string): boolean;
  /** Override the nested editor. The signal aborts when its reply block is removed. */
  prompt?(title: string, initial: string, signal: AbortSignal): Promise<string | undefined>;
}

export interface ReplyBodyComponent extends Component {
  setText(text: string, isStreaming?: boolean): void;
  /** Use the width and full height from render(), with coordinates relative to the unscrolled body. */
  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined;
  dispose(): void;
}

export type ReplyBlockScope = Required<ReplyBodyOptions>;

export interface ReplyBlock extends Component {
  copyRenderedText(): string | undefined;
  dispose?(): void;
}

export type ReplyBlockRenderer = (
  source: string,
  id: string,
  host: ReplyBlockHost,
  scope?: ReplyBlockScope,
) => { component: ReplyBlock } | { errors: readonly string[] };

export interface StreamingBlockInput {
  /** Open snapshots retain complete line endings; closed snapshots omit the newline before the closer. */
  source: string;
  /** Terminal columns allocated to the complete block, including its frame. */
  width: number;
  phase: "open" | "closed";
}

export interface StreamingReplyBlock extends ReplyBlock {
  update(input: StreamingBlockInput): void;
  dispose(): void;
}

export interface ReplyBlockHost {
  /** String attributes following the language in the opening fence. */
  metadata: Readonly<Record<string, string>>;
  actions: ActionScope;
  requestRender(): void;
  theme: Theme;
  pointer: CodeBlockPointer;
}

export type ReplyBlockRegistration = ReplyBlockRenderer | { createStream(host: ReplyBlockHost): StreamingReplyBlock };

export type RegisterReplyBlock = (language: string, registration: ReplyBlockRegistration) => void;

export const REPLY_BLOCKS_CONFIGURE = "dotfiles:reply-blocks:configure";
