import type { Jump } from "./jumps.js";

type Binding = string | Jump | KeyGroup;
type Entry = readonly [key: string, label: string, binding: Binding];

export interface KeyGroup {
  title: string;
  entries: readonly Entry[];
}

function jumps(key: "[" | "]"): KeyGroup {
  const backward = key === "[";
  return {
    title: backward ? "Prev" : "Next",
    entries: [
      [key, "Message", { backward, kind: "message" }],
      ["u", "User", { backward, kind: "user" }],
      ["a", "Answer", { backward, kind: "answer" }],
      ["t", "Tool call", { backward, kind: "tool" }],
      ["c", "Code block", { backward, kind: "code" }],
      ["e", "Error", { backward, kind: "error" }],
    ],
  };
}

const inside: KeyGroup = {
  title: "Inside",
  entries: [
    ["w", "Word", "iw"],
    ["c", "Code block", "ic"],
  ],
};

const gotoMotions: readonly Entry[] = [
  ["g", "First line", "gg"],
  ["j", "Display down", "gj"],
  ["k", "Display up", "gk"],
];

const groups = new Map<string, KeyGroup>([
  ["[", jumps("[")],
  ["]", jumps("]")],
  ["g", { title: "Goto", entries: [...gotoMotions, ["d", "Open target", "gd"]] }],
  [
    "z",
    {
      title: "Fold / View",
      entries: [
        ["a", "Toggle fold", "za"],
        ["o", "Open fold", "zo"],
        ["c", "Close fold", "zc"],
        ["w", "All work", "zw"],
        ["s", "All sections", "zs"],
        ["z", "Center", "zz"],
        ["t", "Top", "zt"],
        ["b", "Bottom", "zb"],
      ],
    },
  ],
]);

const yank: KeyGroup = {
  title: "Yank",
  entries: [
    ["y", "Line", "y"],
    ["w", "Word forward", "w"],
    ["e", "End of word", "e"],
    ["$", "End of line", "$"],
    ["i", "Inside", { ...inside, title: "Yank inside" }],
    ["g", "Goto", { title: "Goto", entries: gotoMotions }],
  ],
};

/** Counts have already been removed. Unlisted yank motions still use the ordinary motion parser. */
export function bindingFor(keys: string, operator: boolean, visual: boolean): Binding | undefined {
  if (!keys) {
    return operator ? yank : "";
  }
  const prefix = keys[0]!;
  let binding: Binding | undefined;
  if (operator) {
    binding = yank.entries.find(([key]) => key === prefix)?.[2];
  } else if (visual && prefix === "i") {
    binding = inside;
  } else {
    binding = groups.get(prefix);
  }
  if (!binding) {
    return keys;
  }
  if (keys.length === 1) {
    return binding;
  }
  if (typeof binding === "object" && "entries" in binding) {
    return binding.entries.find(([key]) => key === keys.slice(1))?.[2];
  }
  return undefined;
}
