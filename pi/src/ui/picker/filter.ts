import { loadNative } from "@dotfiles/pi-native";
import { Input, truncateToWidth } from "@earendil-works/pi-tui";
import { palette as c } from "../palette.ts";
import { fit, marked } from "./presentation.ts";
import type { Filter } from "./types.ts";

export class FilterMenu {
  readonly input = new Input({ prompt: "Type › " });
  private readonly matcher;
  cursor = 0;

  constructor(private readonly options: Filter[]) {
    const { FuzzyMatcher } = loadNative();
    this.matcher = new FuzzyMatcher(options.map((o) => o.type));
  }

  rows() {
    const query = this.input.getValue();
    if (!query) {
      return [{ label: "All", type: "", positions: [] }, ...this.options.map((o) => ({ ...o, positions: [] }))];
    }
    return this.matcher
      .find(query)
      .sort((a, b) => b.score - a.score)
      .map((hit) => ({ ...this.options[hit.index]!, positions: hit.positions }));
  }

  render(width: number, height: number) {
    const types = this.rows();
    const top = Math.max(0, this.cursor - height + 2);
    const lines = types.slice(top, top + height - 1).map((row, i) => {
      const name = row.type ? marked(row.type, row.positions, width) : "全部类型";
      return `${i + top === this.cursor ? "→" : " "}  ${fit(row.label, 8)} ${name}`;
    });
    if (!types.length) {
      lines.push("  没有匹配的类型");
    }
    lines.push(c.overlay2("Enter 应用类型 · Esc 取消"));
    return lines.map((line) => truncateToWidth(line, width));
  }
}
