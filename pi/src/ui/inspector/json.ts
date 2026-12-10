// Node 22+ supplies JSON source text to revivers. Keep numeric literals that a
// JavaScript number would change when the inspector pretty-prints the payload.
const json = JSON as JSON & {
  rawJSON(source: string): { rawJSON: string };
  isRawJSON(value: unknown): value is { rawJSON: string };
};

export const isRawNumber = (value: unknown): value is { rawJSON: string } => json.isRawJSON(value);

export function parseInspectorJson(text: string) {
  return JSON.parse(text, (_key, value, context?: { source?: string }) =>
    typeof value === "number" && context?.source && context.source !== JSON.stringify(value)
      ? json.rawJSON(context.source)
      : value,
  );
}
