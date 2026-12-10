import { createRequire } from "node:module";

export type * from "./bindings.js";

const require = createRequire(import.meta.url);

export function loadNative(): typeof import("./bindings.js") {
  return require("./.gen/pi-native.node");
}
