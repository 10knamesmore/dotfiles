import { CsvError, parse } from "csv-parse/sync";
import { ERROR_ELEMENT } from "../lang/diagnostic.ts";
import type { El } from "../lang/library.ts";
import { validateTree } from "../lang/validate.ts";

export interface TableView {
  title: string;
  root: El;
}

export function parseTable(language: "csv" | "tsv", source: string): TableView | { errors: string[] } {
  let records: string[][];
  try {
    records = parse(source, { delimiter: language === "csv" ? "," : "\t", bom: true, skip_empty_lines: true });
  } catch (error) {
    if (!(error instanceof CsvError)) {
      throw error;
    }
    return { errors: [error.message] };
  }
  const [columns, ...rows] = records;
  if (!columns) {
    return { errors: [] };
  }
  const root = validateTree({ type: "Table", props: { columns, rows }, line: 0 });
  if (root.type === ERROR_ELEMENT) {
    return { errors: [root.props.message] };
  }
  return { title: language.toUpperCase(), root };
}
