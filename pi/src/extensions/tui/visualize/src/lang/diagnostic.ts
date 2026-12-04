import type { El } from "./library.ts";

export const ERROR_ELEMENT = "#error";

export function errorElement(message: string, origin?: El): El {
  return { type: ERROR_ELEMENT, props: { message }, line: origin?.line ?? 0, instance: origin?.instance };
}
