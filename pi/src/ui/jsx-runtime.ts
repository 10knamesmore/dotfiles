import type { Component } from "@earendil-works/pi-tui";

export declare namespace JSX {
  type Element = Component;
  interface ElementChildrenAttribute {
    children: unknown;
  }
}

/** TSX constructs Pi components. Pi supplies the width and owns their render lifecycle. */
export function jsx<Props>(component: (props: Props) => Component, props: Props): Component {
  return component(props);
}

export { jsx as jsxs };
