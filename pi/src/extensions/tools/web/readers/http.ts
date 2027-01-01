// Adapted from pi-web-access extract.ts at 6c5afa1d0d43eef8552284ad73f4bd9f0612a378 (MIT).
import { parseHTML } from "linkedom";
import type TurndownService from "turndown";
import { WebError } from "../errors.ts";
import { readResponseText } from "../http.ts";
import type { WebDocument, WebReader } from "./reader.ts";
import { validatePublicUrl } from "./ssrf.ts";

const MAX_RESPONSE_BYTES = 5 * 1024 * 1024;
const MAX_REDIRECTS = 5;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const HTML_TYPES = new Set(["text/html", "application/xhtml+xml"]);
const PASSTHROUGH_TYPES = new Set([
  "text/plain",
  "text/markdown",
  "text/x-markdown",
  "application/markdown",
  "application/x-markdown",
  "application/json",
  "application/xml",
  "text/xml",
]);

interface FetchResult {
  response: Response;
  finalUrl: URL;
}

export const httpReader: WebReader = {
  supports: (url) => url.protocol === "http:" || url.protocol === "https:",
  read: readHttpDocument,
};

async function readHttpDocument(url: URL, signal: AbortSignal): Promise<WebDocument> {
  const { response, finalUrl } = await fetchFollowingRedirects(url, signal);
  if (!response.ok) {
    discardBody(response);
    throw new WebError("http", `Remote server returned HTTP ${response.status}.`, response.status);
  }

  const contentType = normalizedContentType(response);
  if (!isSupportedContentType(contentType)) {
    discardBody(response);
    const label = contentType || "missing Content-Type";
    throw new WebError("unsupported", `Unsupported response content type: ${label}.`);
  }

  const content = await readResponseText(response, MAX_RESPONSE_BYTES);
  signal.throwIfAborted();
  if (!HTML_TYPES.has(contentType)) {
    return {
      url: finalUrl.toString(),
      title: extractTextTitle(content, finalUrl),
      format: contentType.includes("markdown") ? "markdown" : "text",
      content,
    };
  }

  const extracted = await extractHtml(content, finalUrl);
  return {
    url: finalUrl.toString(),
    title: extracted.title,
    format: "markdown",
    content: extracted.content,
  };
}

async function fetchFollowingRedirects(url: URL, signal: AbortSignal): Promise<FetchResult> {
  let current = await validatePublicUrl(url, signal);

  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects += 1) {
    signal.throwIfAborted();
    const response = await fetch(current, {
      redirect: "manual",
      signal,
      headers: {
        accept:
          "text/html,application/xhtml+xml,text/plain,text/markdown,application/json,application/xml,text/xml;q=0.9,*/*;q=0.1",
        "user-agent": "dotfiles-pi-webfetch/1.0",
      },
    });

    if (!REDIRECT_STATUSES.has(response.status)) {
      return { response, finalUrl: current };
    }

    const location = response.headers.get("location");
    if (!location) {
      return { response, finalUrl: current };
    }
    discardBody(response);
    if (redirects === MAX_REDIRECTS) {
      throw new WebError("invalid_response", "Remote server returned too many redirects.");
    }

    let next: URL;
    try {
      next = new URL(location, current);
    } catch {
      throw new WebError("invalid_response", "Remote server returned an invalid redirect URL.");
    }
    current = await validatePublicUrl(next, signal);
  }

  throw new WebError("invalid_response", "Remote server returned too many redirects.");
}

async function extractHtml(html: string, url: URL): Promise<{ title: string; content: string }> {
  try {
    const { document } = parseHTML(html);
    const documentTitle = document.title?.trim() ?? "";
    const baseUrl = resolveBaseUrl(document.querySelector("base[href]")?.getAttribute("href"), url);

    for (const element of document.querySelectorAll("a[href], img[src], source[src]")) {
      const attribute = element.hasAttribute("href") ? "href" : "src";
      const value = element.getAttribute(attribute);
      if (!value) {
        continue;
      }
      try {
        element.setAttribute(attribute, new URL(value, baseUrl).toString());
      } catch {
        // Leave malformed author-provided links as text instead of failing the page.
      }
    }
    for (const element of document.querySelectorAll("script, style, template")) {
      element.remove();
    }

    const turndown = await getTurndown();
    const content = turndown.turndown(document.body.innerHTML).trim();

    if (!content) {
      throw new WebError("invalid_response", "No readable text was found in the HTML response.");
    }
    return {
      title: documentTitle || fallbackTitle(url),
      content,
    };
  } catch (error) {
    if (error instanceof WebError) {
      throw error;
    }
    throw new WebError("invalid_response", "The HTML response could not be extracted.");
  }
}

function resolveBaseUrl(baseHref: string | null | undefined, pageUrl: URL): URL {
  if (!baseHref) {
    return pageUrl;
  }
  try {
    const baseUrl = new URL(baseHref, pageUrl);
    return baseUrl.protocol === "http:" || baseUrl.protocol === "https:" ? baseUrl : pageUrl;
  } catch {
    return pageUrl;
  }
}

function normalizedContentType(response: Response): string {
  return response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase() ?? "";
}

function isSupportedContentType(contentType: string): boolean {
  return (
    HTML_TYPES.has(contentType) ||
    PASSTHROUGH_TYPES.has(contentType) ||
    contentType.endsWith("+json") ||
    contentType.endsWith("+xml")
  );
}

function extractTextTitle(text: string, url: URL): string {
  if (isMarkdownType(text)) {
    const heading = text
      .match(/^#{1,2}\s+(.+)$/m)?.[1]
      ?.replace(/[*_`]+/g, "")
      .trim();
    if (heading) {
      return heading;
    }
  }
  return fallbackTitle(url);
}

function isMarkdownType(text: string): boolean {
  return /^#{1,2}\s+\S/m.test(text);
}

function fallbackTitle(url: URL): string {
  const segment = url.pathname.split("/").filter(Boolean).at(-1);
  if (!segment) {
    return url.hostname;
  }
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

function discardBody(response: Response): void {
  void response.body?.cancel().catch(() => {
    // The response is already being abandoned; cancellation failure is irrelevant.
  });
}

let turndownInstance: Promise<TurndownService> | undefined;

function getTurndown(): Promise<TurndownService> {
  turndownInstance ??= loadTurndown();
  return turndownInstance;
}

async function loadTurndown(): Promise<TurndownService> {
  const { default: Turndown } = await import("turndown");
  const service = new Turndown({
    headingStyle: "atx",
    codeBlockStyle: "fenced",
    bulletListMarker: "-",
  });
  service.keep(["table"]);
  return service;
}
