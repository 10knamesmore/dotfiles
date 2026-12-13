export const seriesColors = [
  "accent",
  "success",
  "warning",
  "error",
  "syntaxKeyword",
  "syntaxString",
  "syntaxType",
  "syntaxNumber",
];
export const foregroundColors = new Set([
  ...seriesColors,
  "text",
  "dim",
  "muted",
  "mdLink",
  "syntaxFunction",
  "syntaxComment",
]);

export function isColor(value: unknown): value is string {
  return typeof value === "string" && (foregroundColors.has(value) || /^#[\da-f]{3}(?:[\da-f]{3})?$/i.test(value));
}
