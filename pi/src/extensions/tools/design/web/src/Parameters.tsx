import { useRef, type ReactNode } from "react";
import { SlidersHorizontal } from "lucide-react";
import type { DesignConnection } from "@pi-design/react/client";
import type { Parameter, ParameterValue } from "@pi-design/react/protocol";
import { ColorField, Field, Section } from "./ui";

export function Parameters({
  parameters,
  connection,
}: {
  parameters: Record<string, Parameter>;
  connection: DesignConnection;
}) {
  const entries = Object.entries(parameters);
  if (!entries.length) {
    return (
      <div className="parameters-empty">
        <SlidersHorizontal size={24} strokeWidth={1.5} aria-hidden />
        <strong>No parameters yet</strong>
        <p>Ask Pi to add controls for colors, spacing, or other project settings.</p>
      </div>
    );
  }
  return (
    <Section title="Project parameters" action={<span className="parameter-count">{entries.length}</span>}>
      {entries.map(([name, parameter]) => {
        const update = (value: ParameterValue) => connection.edit([{ type: "parameter", name, value }]);
        const label = parameter.label ?? name;
        let control: ReactNode;
        if (parameter.control === "boolean") {
          control = (
            <button
              type="button"
              role="switch"
              aria-checked={Boolean(parameter.value)}
              aria-label={label}
              className={`switch ${parameter.value ? "checked" : ""}`}
              onClick={() => update(!parameter.value)}
            >
              <span />
            </button>
          );
        } else if (parameter.control === "select") {
          control = (
            <select aria-label={label} value={String(parameter.value)} onChange={(event) => update(event.target.value)}>
              {parameter.options?.map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </select>
          );
        } else if (parameter.control === "range") {
          control = (
            <div className="range-control">
              <ParameterSlider name={name} parameter={parameter} connection={connection} />
              <Field
                aria-label={`${label} value`}
                type="number"
                required
                value={Number(parameter.value)}
                min={parameter.min}
                max={parameter.max}
                step={parameter.step ?? 1}
                onCommit={(value) => update(Number(value))}
              />
            </div>
          );
        } else if (parameter.control === "color") {
          control = (
            <ColorField label={label} valueLabel={`${label} color`} value={String(parameter.value)} onCommit={update} />
          );
        } else {
          control = (
            <Field
              aria-label={label}
              type={parameter.control === "number" ? "number" : "text"}
              required={parameter.control === "number"}
              value={String(parameter.value)}
              min={parameter.min}
              max={parameter.max}
              step={parameter.step ?? "any"}
              onCommit={(value) => update(parameter.control === "number" ? Number(value) : value)}
            />
          );
        }
        return (
          <div className={`parameter parameter-${parameter.control}`} key={name}>
            <div className="parameter-name">
              {label}
              {parameter.control === "range" && parameter.min !== undefined && parameter.max !== undefined && (
                <span>
                  {parameter.min} – {parameter.max}
                </span>
              )}
            </div>
            {control}
          </div>
        );
      })}
    </Section>
  );
}

function ParameterSlider({
  name,
  parameter,
  connection,
}: {
  name: string;
  parameter: Parameter;
  connection: DesignConnection;
}) {
  const dragging = useRef(false);
  const finish = () => {
    if (!dragging.current) {
      return;
    }
    dragging.current = false;
    connection.finishEdit();
  };
  return (
    <input
      aria-label={parameter.label ?? name}
      type="range"
      min={parameter.min}
      max={parameter.max}
      step={parameter.step ?? 1}
      value={Number(parameter.value)}
      onPointerDown={(event) => {
        if (event.button !== 0) {
          return;
        }
        dragging.current = true;
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerUp={finish}
      onPointerCancel={finish}
      onLostPointerCapture={finish}
      onBlur={finish}
      onChange={(event) =>
        connection.edit([{ type: "parameter", name, value: Number(event.target.value) }], {
          snapshot: !dragging.current,
        })
      }
    />
  );
}
