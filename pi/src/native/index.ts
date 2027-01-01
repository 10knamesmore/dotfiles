import { createRequire } from "node:module";

export type * from "./bindings.d.ts";

const require = createRequire(import.meta.url);

export function loadNative(): typeof import("./bindings.d.ts") {
  return require("./.gen/pi-native.node");
}
