import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { ArrowDownWideNarrow, Box, ChevronRight, Copy, Ellipsis, Focus, Frame, Pencil, Plus, Type } from "lucide-react";
import type { DesignConnection } from "@pi-design/react/client";
import type { Artboard, ElementBounds, Selection, State } from "@pi-design/react/protocol";
import { Field, IconButton } from "./ui";
import { History } from "./History";
import "./layers.css";

interface Props {
  state: State;
  connection: DesignConnection;
  bounds: Record<string, ElementBounds[]>;
  onFocus: (id: string) => void;
  onSelect: (selection: Selection) => void;
  pending: boolean;
}

const sortLabels = { project: "Project order", position: "Canvas position", name: "Name (A–Z)" };
type Sort = keyof typeof sortLabels;
const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

function readSort(key: string): Sort {
  try {
    const value = localStorage.getItem(key);
    return value === "position" || value === "name" ? value : "project";
  } catch {
    return "project";
  }
}

function sortedBoards(boards: Artboard[], sort: Sort) {
  switch (sort) {
    case "project": {
      return boards;
    }
    case "position": {
      return [...boards].sort((a, b) => a.y - b.y || a.x - b.x);
    }
    case "name": {
      return [...boards].sort((a, b) => byName.compare(a.name, b.name));
    }
  }
}

function reveal(row: HTMLButtonElement | null) {
  if (!row) {
    return;
  }
  // A selection can arrive while the sidebar is hidden.
  const observer = new ResizeObserver(() => {
    if (!row.clientHeight) {
      return;
    }
    observer.disconnect();
    row.scrollIntoView({ block: "nearest" });
  });
  observer.observe(row);
  return () => observer.disconnect();
}

export function Layers({ state, connection, bounds, onFocus, onSelect, pending }: Props) {
  const boards = state.workspace.artboards;
  const sortKey = `pi-design:artboard-sort:${state.project?.id}`;
  const [sort, setSort] = useState(() => readSort(sortKey));
  const focusAfterAdd = useRef<string | null>(null);

  // Canvas needs to render the new board before it can look it up by ID.
  useEffect(() => {
    const id = focusAfterAdd.current;
    if (id && boards.some((board) => board.id === id)) {
      focusAfterAdd.current = null;
      onFocus(id);
    }
  }, [boards, onFocus]);

  function changeSort(value: Sort) {
    setSort(value);
    try {
      localStorage.setItem(sortKey, value);
    } catch {
      // The order still applies to this tab if browser storage is unavailable.
    }
  }

  function add(source?: Artboard) {
    const template = source ?? boards.at(-1);
    const base = source ? `${source.name} copy` : "Artboard";
    let number = source ? 1 : boards.length + 1;
    let name = source ? base : `${base} ${number}`;
    while (boards.some((board) => board.name === name)) {
      name = `${base} ${++number}`;
    }
    const artboard: Artboard = {
      id: crypto.randomUUID(),
      name,
      route: source?.route ?? "/",
      x: boards.length ? Math.max(...boards.map((board) => board.x + board.width)) + 80 : 80,
      y: template?.y ?? 80,
      width: template?.width ?? 1200,
      height: template?.height ?? 800,
    };
    focusAfterAdd.current = artboard.id;
    connection.edit([{ type: "artboard", artboard }]);
    onSelect({ artboard: artboard.id, element: null });
  }

  return (
    <aside className="layers-panel" aria-label="Layers">
      <div className="layers-heading">
        <h2>Artboards</h2>
        <span className="layers-count">{boards.length}</span>
        <label className="layers-sort" title={`Sort artboards · ${sortLabels[sort]}`}>
          <ArrowDownWideNarrow size={16} />
          <select
            aria-label="Sort artboards"
            value={sort}
            onChange={(event) => changeSort(event.currentTarget.value as Sort)}
          >
            {Object.entries(sortLabels).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <IconButton icon={Plus} title="Add artboard" disabled={!state.project} onClick={() => add()} />
      </div>
      <div className="layers-list">
        {sortedBoards(boards, sort).map((board) => (
          <BoardLayers
            key={board.id}
            board={board}
            elements={bounds[board.id] ?? []}
            selection={state.selection}
            connection={connection}
            onFocus={onFocus}
            onSelect={onSelect}
            onDuplicate={() => add(board)}
          />
        ))}
      </div>
      <History history={state.history} connection={connection} pending={pending} />
    </aside>
  );
}

function BoardLayers({
  board,
  elements,
  selection,
  connection,
  onFocus,
  onSelect,
  onDuplicate,
}: {
  board: Artboard;
  elements: ElementBounds[];
  selection: Selection;
  connection: DesignConnection;
  onFocus: (id: string) => void;
  onSelect: (selection: Selection) => void;
  onDuplicate: () => void;
}) {
  const actionsId = useId();
  const active = selection.artboard === board.id;
  const layer = active ? selection.element : null;
  const selected = active && layer === null;
  const [expanded, setExpanded] = useState(active);
  const [renaming, setRenaming] = useState(false);
  const name = board.name || board.id;

  useLayoutEffect(() => {
    if (active) {
      setExpanded(true);
    }
  }, [active, layer]);

  function select(element: string | null) {
    onSelect({ artboard: board.id, element });
  }

  return (
    <div className="layers-board" role="group" aria-label={name}>
      <div className={`layers-row ${selected ? "selected" : ""}`}>
        <IconButton
          className="layers-toggle"
          icon={ChevronRight}
          title={`${expanded ? "Collapse" : "Expand"} ${name}`}
          aria-expanded={expanded}
          disabled={!elements.length}
          onClick={() => setExpanded(!expanded)}
        />
        {renaming ? (
          <Field
            autoFocus
            className="layers-rename"
            aria-label="Rename artboard"
            value={board.name}
            onFocus={(event) => event.currentTarget.select()}
            onBlur={() => setRenaming(false)}
            onCommit={(value) => {
              const name = value.trim();
              if (name && name !== board.name) {
                connection.edit([{ type: "artboard", artboard: { ...board, name } }]);
              }
            }}
          />
        ) : (
          <>
            <button
              className="layers-name"
              ref={selected ? reveal : undefined}
              aria-current={selected || undefined}
              title={`${name} · Double-click to zoom`}
              onClick={() => select(null)}
              onDoubleClick={() => onFocus(board.id)}
            >
              <Frame size={14} />
              <span>{name}</span>
            </button>
            <span className="layers-count">{elements.length || ""}</span>
            <IconButton
              icon={Focus}
              className="layers-zoom"
              title={`Zoom to ${name}`}
              onClick={() => {
                if (!active) {
                  select(null);
                }
                onFocus(board.id);
              }}
            />
            <IconButton icon={Ellipsis} title={`Actions for ${name}`} popoverTarget={actionsId} />
            <div className="layers-actions" popover="auto" id={actionsId}>
              <button onClick={() => setRenaming(true)}>
                <Pencil size={14} /> Rename
              </button>
              <button popoverTarget={actionsId} popoverTargetAction="hide" onClick={onDuplicate}>
                <Copy size={14} /> Duplicate
              </button>
            </div>
          </>
        )}
      </div>
      {expanded && elements.length > 0 && (
        <div className="layers-children">
          {elements.map((element) => {
            const text = element.kind === "text";
            const Icon = text ? Type : Box;
            const current = layer === element.id;
            return (
              <button
                key={element.id}
                className="layers-element"
                aria-current={current || undefined}
                ref={current ? reveal : undefined}
                title={element.id}
                onClick={() => select(element.id)}
              >
                <Icon size={14} />
                <span>{text ? element.text.trim() || element.id : element.id}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
