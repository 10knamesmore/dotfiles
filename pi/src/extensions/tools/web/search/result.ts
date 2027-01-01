import { truncateHead } from "@earendil-works/pi-coding-agent";
import { cleanUrl } from "./response.ts";
import type { SearchSource } from "./types.ts";

const TRUNCATION_NOTICE = "Search output shortened. Request fewer results or use webfetch to read a source.";
const TRUNCATION_SUFFIX = `\n\n${TRUNCATION_NOTICE}`;

export function formatSearch(sources: SearchSource[]): string {
  const sections = sources.map((source, index) => {
    const metadata = [
      source.providers.join(" + "),
      source.date,
      source.siteName,
      source.authority !== undefined ? `DeepSeek authority ${source.authority}/4` : undefined,
      source.rerankScore !== undefined ? `DeepSeek rerank ${source.rerankScore}/3` : undefined,
    ]
      .filter(Boolean)
      .join(" · ");
    return [`${index + 1}. ${source.title}`, source.url, metadata, source.summary].filter(Boolean).join("\n");
  });
  if (sections.length === 0) {
    sections.push("No linked sources returned.");
  }
  const output = truncateHead(sections.join("\n\n"), { maxBytes: 40 * 1024, maxLines: 1_800 });
  return output.content + (output.truncated ? TRUNCATION_SUFFIX : "");
}

export interface SearchResult {
  sources: {
    url: string;
    key: string;
    domain: string;
    title: string;
    metadata?: string;
    summary: string;
  }[];
  notice?: string;
}

/** Sessions store the count and formatted text. Leave unrecognized layouts intact for the plain text view. */
export function parseSearch(text: string, count: number): SearchResult | undefined {
  const notice = text.endsWith(TRUNCATION_SUFFIX) ? TRUNCATION_NOTICE : undefined;
  const content = notice ? text.slice(0, -TRUNCATION_SUFFIX.length) : text;
  // Excerpts can contain blank lines and numbered lists. A source starts with a numbered title followed by a URL.
  const headings = [...content.matchAll(/(?:^|\n\n)(\d+)\. ([^\n]+(?:\n[^\n]+)*?)\n(https?:\/\/\S+)(?=\n|$)/g)];
  if (headings[0]?.index !== 0 || headings.length > count || (headings.length < count && !notice)) {
    return;
  }
  const sources: SearchResult["sources"] = [];
  for (const [i, heading] of headings.entries()) {
    const [, rank, title, url] = heading;
    const key = cleanUrl(url);
    if (Number(rank) !== i + 1 || !title || !url || !key) {
      return;
    }
    const body = content.slice(heading.index + heading[0].length + 1, headings[i + 1]?.index);
    const metadata = /^(?:deepseek|exa)\b[^\n]*/.exec(body)?.[0];
    const summary = metadata ? body.slice(metadata.length + 1) : body;
    sources.push({ title, url, key, domain: new URL(key).hostname, metadata, summary });
  }
  return { sources, notice };
}
