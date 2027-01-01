import { useLayoutEffect, useState, type ReactNode } from "react";
import { Box, Frame, Link2, RotateCcw, Trash2, Type } from "lucide-react";
import type { DesignConnection } from "@pi-design/react/client";
import type { Artboard, ElementBounds, State } from "@pi-design/react/protocol";
import { ColorField, Field, IconButton, Section, TextArea } from "./ui";
import "./inspector.css";

interface Props {
  state: State;
  connection: DesignConnection;
  element?: ElementBounds;
  sharedCount: number;
}

const sections = {
  Layout: [
    ["width", "Width"],
    ["height", "Height"],
    ["padding", "Padding"],
    ["gap", "Gap"],
    ["display", "Display", ["block", "flex", "grid", "inline", "inline-block", "inline-flex", "inline-grid", "none"]],
    ["position", "Position", ["static", "relative", "absolute", "fixed", "sticky"]],
    ["flexDirection", "Direction", ["row", "column", "row-reverse", "column-reverse"]],
    [
      "alignItems",
      "Align items",
      ["normal", "start", "center", "end", "stretch", "baseline", "flex-start", "flex-end"],
    ],
    [
      "justifyContent",
      "Justify",
      ["normal", "start", "center", "end", "space-between", "space-around", "space-evenly"],
    ],
    ["borderRadius", "Radius"],
  ],
  Typography: [
    ["fontFamily", "Font family", ["sans-serif", "serif", "monospace", "system-ui"]],
    ["fontSize", "Font size"],
    ["fontWeight", "Weight"],
    ["lineHeight", "Line height"],
    ["letterSpacing", "Letter spacing"],
    ["textAlign", "Text alignment", ["start", "left", "center", "right", "end", "justify"]],
    ["color", "Color", "color"],
  ],
  Appearance: [
    ["backgroundColor", "Fill", "color"],
    ["borderColor", "Border", "color"],
    ["borderWidth", "Border width"],
    ["borderStyle", "Border style", ["solid", "dashed", "dotted", "double", "none"]],
    ["opacity", "Opacity"],
    ["boxShadow", "Shadow"],
  ],
} as const;
const fields = Object.values(sections).flat();
type Property = (typeof fields)[number][0];
type ComputedStyles = Partial<Record<Property, string>>;

function useComputedStyles(board: string | null, id: string | null, element?: ElementBounds) {
  const [values, setValues] = useState<ComputedStyles>({});
  useLayoutEffect(() => {
    if (!board || !id) {
      return;
    }
    const frame = document.querySelector<HTMLIFrameElement>(`iframe[data-artboard-id="${CSS.escape(board)}"]`);
    const doc = frame?.contentDocument;
    const view = doc?.defaultView;
    if (!doc || !view) {
      setValues({});
      return;
    }
    const selector = `[data-design-id="${CSS.escape(id)}"]`;
    let pending = 0;
    const read = () => {
      pending = 0;
      const node = doc.querySelector(selector);
      const next: ComputedStyles = {};
      if (node) {
        const style = view.getComputedStyle(node);
        for (const [property] of fields) {
          next[property] = style[property];
        }
      }
      setValues((prev) => (fields.every(([key]) => prev[key] === next[key]) ? prev : next));
    };
    function schedule() {
      if (!pending) {
        pending = requestAnimationFrame(read);
      }
    }
    // A color or font change can leave the bounds message unchanged.
    const observer = new MutationObserver(schedule);
    observer.observe(doc, { subtree: true, attributes: true, childList: true, characterData: true });
    doc.addEventListener("transitionend", schedule);
    view.addEventListener("resize", schedule);
    read();
    return () => {
      cancelAnimationFrame(pending);
      observer.disconnect();
      doc.removeEventListener("transitionend", schedule);
      view.removeEventListener("resize", schedule);
    };
  }, [board, id, element]);
  return values;
}

function styleValue(value: string) {
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  return /^-?(?:\d+\.?\d*|\.\d+)$/.test(trimmed) ? Number(trimmed) : trimmed;
}

export function Inspector({ state, connection, element, sharedCount }: Props) {
  const { artboard: board, element: selected } = state.selection;
  const artboard = state.workspace.artboards.find((item) => item.id === board);
  const saved = selected ? state.design.elements[selected] : undefined;
  const style = saved?.style ?? {};
  const computed = useComputedStyles(board, selected, element);
  const overrides = fields.filter(([name]) => style[name] !== undefined).length;
  const isText = element?.kind === "text";
  const order: (keyof typeof sections)[] = isText
    ? ["Typography", "Layout", "Appearance"]
    : ["Layout", "Appearance", "Typography"];

  function control([property, label, kind]: (typeof fields)[number]) {
    const override = style[property];
    const actual = computed[property];
    const value = String(override ?? actual ?? "");
    const title = actual ? `Computed: ${actual}` : undefined;
    function change(next: string | number | null) {
      if (!selected || next === (override ?? null)) {
        return;
      }
      connection.edit([{ type: "style", element: selected, style: { [property]: next } }]);
    }
    let field: ReactNode;
    if (kind === "color") {
      field = (
        <ColorField
          label={label}
          valueLabel={`${label} value`}
          value={value}
          color={actual ?? ""}
          onCommit={(color) => change(color.trim() || null)}
        />
      );
    } else if (kind) {
      field = (
        <select aria-label={property} value={value} onChange={(event) => change(event.target.value)}>
          {!kind.some((item) => item === value) && <option value={value}>{value || "—"}</option>}
          {kind.map((option) => (
            <option key={option}>{option}</option>
          ))}
        </select>
      );
    } else {
      field = (
        <Field
          aria-label={property}
          value={value}
          placeholder="—"
          suffix={actual === `${value}px` ? "px" : undefined}
          onCommit={(text) => change(styleValue(text))}
        />
      );
    }
    return (
      <div className="style-control" data-property={property} key={property} title={title}>
        <div className="style-label">
          <span>{label}</span>
          {override !== undefined && (
            <>
              {actual && actual !== value && actual !== `${value}px` && <small>{actual}</small>}
              <IconButton icon={RotateCcw} title={`Reset ${label}`} onClick={() => change(null)} />
            </>
          )}
        </div>
        {field}
      </div>
    );
  }
  let content: ReactNode;
  if (selected) {
    content = (
      <>
        <div className="selection-heading">
          <span className="selection-icon">{isText ? <Type size={16} /> : <Box size={16} />}</span>
          <div>
            <strong title={selected}>{selected}</strong>
            <span className="selection-source">
              {element && <code>{`<${element.tag}>`}</code>}
              {artboard?.name}
            </span>
          </div>
          {overrides > 0 && (
            <span className="override-count">
              {overrides} {overrides === 1 ? "override" : "overrides"}
            </span>
          )}
        </div>
        {sharedCount > 1 && (
          <div className="shared-scope">
            <Link2 size={14} />
            Edits apply to {sharedCount} artboards
          </div>
        )}
        {order.map((name) => (
          <Section title={name} key={name}>
            {name === "Typography" && isText && (
              <TextArea
                aria-label="Element text"
                title="Enter to apply · Shift+Enter for a new line · Esc to cancel"
                className="element-text"
                rows={3}
                value={saved?.text ?? element.text}
                onCommit={(text) => connection.edit([{ type: "text", element: selected, text }])}
              />
            )}
            <div className="style-grid">{sections[name].map(control)}</div>
          </Section>
        ))}
      </>
    );
  } else if (artboard) {
    content = <ArtboardInspector artboard={artboard} connection={connection} />;
  } else {
    content = (
      <Section title="Canvas">
        <div className="canvas-summary">
          <Frame size={16} />
          <strong>{state.workspace.artboards.length}</strong>
          <span>{state.workspace.artboards.length === 1 ? "artboard" : "artboards"}</span>
        </div>
        <p className="selection-hint">Select an artboard or element to edit its properties.</p>
      </Section>
    );
  }
  return <div className="inspector-scroll">{content}</div>;
}

function ArtboardInspector({ artboard, connection }: { artboard: Artboard; connection: DesignConnection }) {
  const change = (patch: Partial<Artboard>) =>
    connection.edit([{ type: "artboard", artboard: { ...artboard, ...patch } }]);
  const numberField = (property: "x" | "y" | "width" | "height", prefix: string) => (
    <Field
      aria-label={`Artboard ${property}`}
      prefix={prefix}
      type="number"
      step="any"
      required
      value={artboard[property]}
      onCommit={(value) => {
        if (property === "x" || property === "y" || Number(value) > 0) {
          change({ [property]: Number(value) });
        }
      }}
    />
  );
  return (
    <>
      <div className="selection-heading">
        <span className="selection-icon">
          <Frame size={17} />
        </span>
        <strong>{artboard.name}</strong>
        <IconButton
          icon={Trash2}
          title="Remove artboard"
          onClick={() => connection.edit([{ type: "remove_artboard", id: artboard.id }])}
        />
      </div>
      <Section title="Artboard">
        <Field aria-label="Artboard name" value={artboard.name} onCommit={(value) => change({ name: value })} />
        <Field aria-label="Artboard route" value={artboard.route} onCommit={(value) => change({ route: value })} />
        <div className="field-grid">
          {numberField("x", "X")}
          {numberField("y", "Y")}
          {numberField("width", "W")}
          {numberField("height", "H")}
        </div>
        <p className="selection-hint">Press P to interact with this artboard, or C to add a comment.</p>
      </Section>
    </>
  );
}
