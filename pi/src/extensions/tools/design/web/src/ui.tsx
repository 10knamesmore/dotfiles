import { useLayoutEffect, useRef, useState } from "react";
import type { ButtonHTMLAttributes, DOMAttributes, InputHTMLAttributes, ReactNode } from "react";
import type { LucideIcon } from "lucide-react";

export function IconButton({
  icon: Icon,
  title,
  active,
  className = "",
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { icon: LucideIcon; title: string; active?: boolean }) {
  return (
    <button
      type="button"
      aria-label={title}
      title={title}
      aria-pressed={active}
      className={`icon-button ${active ? "active" : ""} ${className}`}
      {...props}
    >
      <Icon size={16} strokeWidth={1.7} />
    </button>
  );
}

export function Section({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="inspector-section">
      <div className="section-heading">
        <h3>{title}</h3>
        {action}
      </div>
      {children}
    </section>
  );
}

function useDraft<T extends HTMLInputElement | HTMLTextAreaElement>(
  value: string,
  onCommit: (value: string) => void,
  props: DOMAttributes<T>,
) {
  const [draft, setDraft] = useState<string>();
  const cancel = useRef(false);
  return {
    value: draft ?? value,
    onChange(event: React.ChangeEvent<T>) {
      setDraft(event.currentTarget.value);
    },
    onBlur(event: React.FocusEvent<T>) {
      const input = event.currentTarget;
      if (!cancel.current && draft !== undefined && input.value !== value && input.validity.valid) {
        onCommit(input.value);
      }
      cancel.current = false;
      setDraft(undefined);
      props.onBlur?.(event);
    },
    onKeyDown(event: React.KeyboardEvent<T>) {
      props.onKeyDown?.(event);
      if (event.defaultPrevented || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) {
        return;
      }
      const newline = event.shiftKey && event.currentTarget instanceof HTMLTextAreaElement;
      if (event.key !== "Escape" && (event.key !== "Enter" || newline)) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      cancel.current = event.key === "Escape";
      if (cancel.current || event.currentTarget.reportValidity()) {
        event.currentTarget.blur();
      }
    },
  };
}

export function Field({
  value,
  onCommit,
  prefix,
  suffix,
  className = "",
  ...props
}: Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "prefix"> & {
  value: string | number;
  onCommit: (value: string) => void;
  prefix?: ReactNode;
  suffix?: ReactNode;
}) {
  const input = useDraft<HTMLInputElement>(String(value), onCommit, props);
  return (
    <label className={`field ${className}`}>
      {prefix !== undefined && (
        <span className="field-prefix" aria-hidden>
          {prefix}
        </span>
      )}
      <input {...props} {...input} />
      {suffix && (
        <span className="field-suffix" aria-hidden>
          {suffix}
        </span>
      )}
    </label>
  );
}

export function TextArea({
  value,
  onCommit,
  ...props
}: Omit<React.TextareaHTMLAttributes<HTMLTextAreaElement>, "value" | "onChange"> & {
  value: string;
  onCommit: (value: string) => void;
}) {
  const input = useDraft<HTMLTextAreaElement>(value, onCommit, props);
  return <textarea {...props} {...input} />;
}

export function ColorField({
  label,
  valueLabel,
  value,
  color = value,
  onCommit,
}: {
  label: string;
  valueLabel: string;
  value: string;
  color?: string;
  onCommit: (value: string) => void;
}) {
  const picker = useRef<HTMLInputElement>(null);
  const preview = CSS.supports("color", color) && !color.includes("var(");
  useLayoutEffect(() => {
    const input = picker.current;
    if (!input) {
      return;
    }
    // The swatch keeps the CSS color and alpha. The native picker needs an opaque sRGB hex value.
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    const context = canvas.getContext("2d");
    if (!context) {
      input.hidden = true;
      return;
    }
    context.fillStyle = color;
    if (context.fillStyle.startsWith("#")) {
      input.value = context.fillStyle;
      return;
    }
    context.fillRect(0, 0, 1, 1);
    const [r, g, b] = context.getImageData(0, 0, 1, 1).data;
    input.value = `#${[r, g, b].map((channel) => channel.toString(16).padStart(2, "0")).join("")}`;
  }, [color]);
  useLayoutEffect(() => {
    const input = picker.current;
    if (!input) {
      return;
    }
    // The native change event commits the picker once; React onChange includes intermediate input events.
    const commit = () => onCommit(input.value);
    input.addEventListener("change", commit);
    return () => input.removeEventListener("change", commit);
  }, [preview, onCommit]);

  return (
    <div className="color-field">
      {preview && (
        <span className="color-swatch">
          <span style={{ backgroundColor: color }} title={color}>
            <input ref={picker} type="color" aria-label={label} />
          </span>
        </span>
      )}
      <Field aria-label={valueLabel} value={value} placeholder="CSS color" onCommit={onCommit} />
    </div>
  );
}
