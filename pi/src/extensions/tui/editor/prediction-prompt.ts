import { mkdir, open, readFile, rename, rm, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

export const PREDICTION_SCHEMA = {
  type: "object",
  properties: { suggestion: { type: ["string", "null"] } },
  required: ["suggestion"],
  additionalProperties: false,
};

function withSchema(prompt: string): string {
  return `${prompt}\n\nReturn only JSON matching this schema: ${JSON.stringify(PREDICTION_SCHEMA)}.`;
}

interface PredictionPrompt {
  text: string;
  version: string;
}

const LOCAL_PROMPT: PredictionPrompt = {
  version: "5.3 (local)",
  text: withSchema(`This is an app-generated request for a suggested next user message. The user did not write this message.

Your suggestion will appear in the user's empty message composer. They can accept it, edit it, or ignore it; it will not be sent automatically.

Predict the single message this user is most likely to type next from the visible conversation. Use the whole conversation to understand their current intent and the latest exchange. Choose the action and specific object that best continue that intent, rather than a generally useful follow-up. Express its core naturally in the user's voice, keeping the requirements needed to retain its meaning. Choose the strongest grounded move even if several continuations are possible; uncertainty about exact wording or incidental details is not a reason to return null. Only return null when the conversation involves personal, emotional, or interpersonal matters. Or when the user has asked the model to quiz them and a prediction would reveal an answer.

Set suggestion to exactly one natural user message, one line, at most 240 characters, or null. No alternatives or explanation.`),
};

const authFile = join(process.env.CODEX_HOME || join(homedir(), ".codex"), "auth.json");
const CONFIG_TTL_MS = 24 * 60 * 60_000;
const CONFIG_RETRY_MS = 5 * 60_000;
const CONFIG_TIMEOUT_MS = 3_000;

interface CachedPrompt {
  authRevision: string;
  expiresAt: number;
  prompt: PredictionPrompt;
}

async function readCache(path: string, authRevision: string): Promise<CachedPrompt | undefined> {
  try {
    const entry: CachedPrompt = JSON.parse(await readFile(path, "utf8"));
    if (entry.authRevision !== authRevision || typeof entry.expiresAt !== "number") {
      return;
    }
    if (typeof entry.prompt?.text !== "string" || typeof entry.prompt.version !== "string") {
      return;
    }
    return entry;
  } catch {
    return undefined;
  }
}

// The exclusive temporary file also elects one process to refresh the shared prompt.
async function beginRefresh(path: string, signal: AbortSignal) {
  for (;;) {
    signal.throwIfAborted();
    try {
      return await open(path, "wx", 0o600);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
        throw error;
      }
    }
    const active = await stat(path).catch(() => undefined);
    if (active && Date.now() - active.mtimeMs > 2 * CONFIG_TIMEOUT_MS) {
      await rm(path, { force: true });
    }
    await delay(50, undefined, { signal });
  }
}

async function fetchPrompt(signal: AbortSignal): Promise<PredictionPrompt | undefined> {
  const { tokens } = JSON.parse(await readFile(authFile, { encoding: "utf8", signal }));
  if (!tokens?.access_token || !tokens.account_id) {
    return;
  }

  const response = await fetch("https://chatgpt.com/backend-api/wham/predictions/config", {
    headers: {
      Authorization: `Bearer ${tokens.access_token}`,
      "ChatGPT-Account-Id": tokens.account_id,
      "OAI-Product-Sku": "CODEX",
      Accept: "application/json",
    },
    redirect: "error",
    signal,
  });
  if (!response.ok) {
    await response.body?.cancel();
    return;
  }

  const config = (await response.json()) as { prompt?: string; prompt_with_schema?: string; prompt_version: string };
  if (typeof config.prompt_version !== "string") {
    return;
  }
  if (typeof config.prompt_with_schema === "string" && config.prompt_with_schema.trim()) {
    return { text: config.prompt_with_schema, version: config.prompt_version };
  }
  if (typeof config.prompt !== "string" || !config.prompt.trim()) {
    return;
  }
  return { text: withSchema(config.prompt), version: config.prompt_version };
}

export async function getPredictionPrompt(signal: AbortSignal): Promise<PredictionPrompt> {
  const auth = await stat(authFile).catch(() => undefined);
  if (!auth) {
    return LOCAL_PROMPT;
  }
  const authRevision = `${auth.dev}:${auth.ino}:${auth.mtimeMs}`;
  const directory = join(getAgentDir(), "cache");
  const path = join(directory, "prediction-prompt.json");
  const previous = await readCache(path, authRevision);
  if (previous && Date.now() < previous.expiresAt) {
    return previous.prompt;
  }

  const deadline = AbortSignal.any([signal, AbortSignal.timeout(CONFIG_TIMEOUT_MS)]);
  const temporary = `${path}.tmp`;
  let prompt = previous?.prompt ?? LOCAL_PROMPT;
  try {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const file = await beginRefresh(temporary, deadline);
    let published = false;
    try {
      // Another Pi may have refreshed the cache while we waited.
      const current = await readCache(path, authRevision);
      if (current && Date.now() < current.expiresAt) {
        return current.prompt;
      }
      const latest = await fetchPrompt(deadline).catch(() => undefined);
      signal.throwIfAborted();
      prompt = latest ?? prompt;
      const expiresAt = Date.now() + (latest ? CONFIG_TTL_MS : CONFIG_RETRY_MS);
      const entry: CachedPrompt = { authRevision, expiresAt, prompt };
      await file.writeFile(`${JSON.stringify(entry)}\n`);
      await rename(temporary, path);
      published = true;
    } finally {
      await file.close();
      if (!published) {
        await rm(temporary, { force: true });
      }
    }
  } catch {
    signal.throwIfAborted();
  }
  return prompt;
}
