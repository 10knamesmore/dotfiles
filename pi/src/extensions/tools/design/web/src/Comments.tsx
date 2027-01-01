import { useEffect, useRef, useState } from "react";
import { Check, MapPin, MessageCircle, RotateCcw, Trash2, X } from "lucide-react";
import type { DesignConnection } from "@pi-design/react/client";
import type { CommentAnchor, DesignComment, State } from "@pi-design/react/protocol";
import { IconButton, TextArea } from "./ui";

export interface CommentDraft {
  anchor: CommentAnchor;
  text: string;
  blocked?: boolean;
}

export function Comments({
  state,
  connection,
  draft,
  onDraft,
  active,
  onActive,
}: {
  state: State;
  connection: DesignConnection;
  draft: CommentDraft | null;
  onDraft: (draft: CommentDraft | null) => void;
  active: string | null;
  onActive: (comment: DesignComment) => void;
}) {
  const [showResolved, setShowResolved] = useState(false);
  const editor = useRef<HTMLTextAreaElement>(null);
  const selected = useRef<HTMLElement>(null);
  useEffect(() => {
    if (draft && !active) {
      editor.current?.focus();
    }
  }, [draft?.anchor, draft?.blocked, active]);
  useEffect(() => {
    if (active) {
      selected.current?.scrollIntoView({ block: "nearest" });
    }
  }, [active]);
  const comments = state.workspace.comments.filter((comment) => showResolved || !comment.resolved);
  const update = (comment: DesignComment) => connection.edit([{ type: "comment", comment }]);
  function submit() {
    if (!draft?.text.trim()) {
      return;
    }
    update({ id: crypto.randomUUID(), text: draft.text.trim(), resolved: false, anchor: draft.anchor });
    onDraft(null);
  }
  const anchorName = (anchor: CommentAnchor) => {
    const board = state.workspace.artboards.find((item) => item.id === anchor.artboard)?.name ?? anchor.artboard;
    return `${board} / ${anchor.element ?? `${Math.round(anchor.x ?? 0)}, ${Math.round(anchor.y ?? 0)}`}`;
  };
  return (
    <div className="comments-panel">
      <div className="comments-heading">
        <span>{state.workspace.comments.filter((item) => !item.resolved).length} open</span>
        <button
          className={`text-button ${showResolved ? "selected" : ""}`}
          onClick={() => setShowResolved(!showResolved)}
        >
          {showResolved ? "Hide resolved" : "Show resolved"}
        </button>
      </div>
      {draft && (
        <form
          className="comment-card draft-comment"
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <div className="comment-anchor">
            <MapPin size={13} />
            <span title={anchorName(draft.anchor)}>{anchorName(draft.anchor)}</span>
            <IconButton icon={X} title="Discard draft" onClick={() => onDraft(null)} />
          </div>
          <textarea
            ref={editor}
            aria-label="New comment"
            rows={4}
            placeholder="Add a comment…"
            value={draft.text}
            onChange={(event) => onDraft({ anchor: draft.anchor, text: event.target.value })}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) {
                return;
              }
              if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                event.preventDefault();
                submit();
              }
              if (event.key === "Escape") {
                event.preventDefault();
                if (draft.text) {
                  event.currentTarget.blur();
                } else {
                  onDraft(null);
                }
              }
            }}
          />
          {draft.blocked && <p role="status">Post or discard this draft before choosing another location.</p>}
          <div className="comment-footer">
            <button type="submit" className="primary-button" disabled={!draft.text.trim()} title="⌘Enter / Ctrl+Enter">
              Add comment
            </button>
          </div>
        </form>
      )}
      {comments.map((comment) => (
        <article
          key={comment.id}
          ref={active === comment.id ? selected : undefined}
          className={`comment-card ${comment.resolved ? "resolved" : ""} ${active === comment.id ? "active" : ""}`}
        >
          <div className="comment-anchor">
            <MessageCircle size={13} />
            <button onClick={() => onActive(comment)}>{anchorName(comment.anchor)}</button>
            <IconButton
              icon={comment.resolved ? RotateCcw : Check}
              title={comment.resolved ? "Reopen comment" : "Resolve comment"}
              onClick={(event) => {
                event.stopPropagation();
                update({ ...comment, resolved: !comment.resolved });
              }}
            />
            <IconButton
              icon={Trash2}
              title="Remove comment"
              onClick={(event) => {
                event.stopPropagation();
                connection.edit([{ type: "remove_comment", id: comment.id }]);
              }}
            />
          </div>
          <TextArea
            aria-label="Comment text"
            rows={Math.max(2, Math.min(8, Math.ceil(comment.text.length / 33)))}
            value={comment.text}
            onCommit={(text) => update({ ...comment, text })}
          />
          {comment.resolved && (
            <div className="resolved-stamp">
              <Check size={12} />
              Resolved
            </div>
          )}
        </article>
      ))}
      {!comments.length && !draft && (
        <div className="comments-empty">
          <MessageCircle size={28} strokeWidth={1.2} />
          <span>No comments</span>
          <span>Press C, then click the artboard to leave a note.</span>
        </div>
      )}
    </div>
  );
}
