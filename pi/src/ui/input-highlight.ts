import { loadNative, type SyntaxRun } from "@dotfiles/pi-native";
import { highlightCode, type Theme, type ThemeStyle } from "@earendil-works/pi-coding-agent";
import { parseColor } from "@earendil-works/pi-tui";

export type InputLanguage = Parameters<ReturnType<typeof loadNative>["highlightInput"]>[0];

// Resolved Neovim groups after config.colorscheme's Tokyo Night overrides.
function palette(light: boolean) {
  const styles = new Map<string, ThemeStyle>();
  function group(names: string, moon: string, day: string, emphasis?: "italic" | "boldItalic") {
    const style = { fg: parseColor(light ? day : moon), italic: !!emphasis, bold: emphasis === "boldItalic" };
    for (const name of names.split(" ")) {
      styles.set(name, style);
    }
  }
  group("none variable", "#c8d3f5", "#3760bf");
  group("variable.member property option", "#4fd6be", "#387068");
  group("variable.parameter", "#ffc777", "#8c6c3e");
  group("string.documentation", "#ffc777", "#8c6c3e", "italic");
  group("variable.builtin module.builtin", "#ff757f", "#f52a65");
  group("variable.builtin.bash", "#ff757f", "#f52a65", "boldItalic");
  group("type.builtin", "#589ed7", "#4094a3");
  group("type tag attribute.builtin constant.builtin string.special.path git.remote", "#65bcff", "#188092");
  group("function.builtin", "#65bcff", "#188092", "boldItalic");
  group("function function.call function.method function.method.call", "#82aaff", "#2e7de9", "boldItalic");
  group("module attribute function.macro keyword.directive keyword.import", "#86e1fc", "#007197");
  group("operator keyword.operator punctuation.delimiter punctuation.special", "#89ddff", "#006a83");
  group("punctuation.bracket", "#828bb8", "#6172b0");
  group(
    "keyword.conditional keyword.exception keyword.repeat string.escape escape subcommand glob",
    "#c099ff",
    "#9854f1",
  );
  group("constructor keyword.function", "#c099ff", "#9854f1", "boldItalic");
  group("keyword keyword.type keyword.return", "#fca7ea", "#7847bd", "boldItalic");
  group("boolean constant number", "#ff966c", "#b15c00", "boldItalic");
  group("option.value git.ref", "#ff966c", "#b15c00");
  group("label", "#82aaff", "#2e7de9");
  group("string", "#c3e88d", "#587539", "italic");
  group("string.regexp string.special", "#b4f9f8", "#2e5857");
  group("regex.anchor regex.quantifier", "#ff966c", "#b15c00");
  group("regex.group regex.alternation", "#c099ff", "#9854f1");
  group("regex.class", "#4fd6be", "#387068");
  group("regex.class.escape", "#65bcff", "#188092");
  group("regex.escape", "#89ddff", "#006a83");
  group("regex.name", "#ffc777", "#8c6c3e");
  group("comment comment.documentation", "#636da6", "#848cb5", "italic");
  return styles;
}

const moon = palette(false);
const day = palette(true);

function runStyle(styles: Map<string, ThemeStyle>, { capture, inString }: SyntaxRun) {
  if (inString && capture === "none") {
    return styles.get("string")!;
  }
  const style = styles.get(capture) ?? styles.get("none")!;
  return inString && !style.italic ? { ...style, italic: true } : style;
}

export function highlightInput(source: string, language: InputLanguage, theme: Theme, lineCount: number): string[] {
  let runs: SyntaxRun[];
  try {
    runs = loadNative().highlightInput(language, source);
  } catch {
    // A running Pi may still hold the previous native module across /reload.
    return highlightCode(source, language);
  }
  const styles = theme.appearance === "light" ? day : moon;
  const lines = [""];
  let start = 0;
  for (const run of runs) {
    const style = runStyle(styles, run);
    // A multiline capture must not style the next line's gutter or prompt.
    for (const [index, part] of source.slice(start, run.end).split("\n").entries()) {
      if (index) {
        if (lines.length === lineCount) {
          return lines;
        }
        lines.push("");
      }
      lines[lines.length - 1] += part.trim() ? theme.style(part, style) : part;
    }
    start = run.end;
  }
  return lines;
}
