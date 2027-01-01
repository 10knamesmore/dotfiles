import { readPersonalConfig, resolveTierModel } from "@dotfiles/pi-config";
import { getSupportedThinkingLevels, type Usage } from "@earendil-works/pi-ai";
import {
  compact,
  SettingsManager,
  type ExtensionAPI,
  type SessionBeforeCompactEvent,
} from "@earendil-works/pi-coding-agent";

type Preparation = SessionBeforeCompactEvent["preparation"];

function fileHistory(sessionId: string, leaf: string): string {
  return `<pi-use>
需要回顾压缩前读过或改过的文件时，加载 pi-use skill。在 python_repl 中执行 \`import pi_use\`，用 \`pi_use.session("${sessionId}").tool_calls(leaf="${leaf}")\` 查询 read、apply_patch、edit 和 write 记录。核对文件当前内容请用 read。
</pi-use>`;
}

// Keep generated footers out of the next <previous-summary> update.
function summaryBody(summary: string): string {
  return summary.replace(/(?:\n\n<(pi-use|read-files|modified-files)>\n[^<]*\n<\/\1>)+$/, "");
}

function combinedUsage(a?: Usage, b?: Usage): Usage | undefined {
  if (!a || !b) {
    return a ?? b;
  }
  const usage: Usage = {
    input: a.input + b.input,
    output: a.output + b.output,
    cacheRead: a.cacheRead + b.cacheRead,
    cacheWrite: a.cacheWrite + b.cacheWrite,
    totalTokens: a.totalTokens + b.totalTokens,
    cost: {
      input: a.cost.input + b.cost.input,
      output: a.cost.output + b.cost.output,
      cacheRead: a.cost.cacheRead + b.cost.cacheRead,
      cacheWrite: a.cost.cacheWrite + b.cost.cacheWrite,
      total: a.cost.total + b.cost.total,
      totalFromProvider: a.cost.totalFromProvider === true && b.cost.totalFromProvider === true,
    },
  };
  for (const key of ["cacheWrite1h", "reasoning", "imageOutput"] as const) {
    if (a[key] !== undefined || b[key] !== undefined) {
      usage[key] = (a[key] ?? 0) + (b[key] ?? 0);
    }
  }
  return usage;
}

export default function registerSessionCompaction(pi: ExtensionAPI): void {
  pi.on("session_before_compact", async (event, ctx) => {
    const requests = new AbortController();
    const signal = AbortSignal.any([event.signal, requests.signal]);
    try {
      signal.throwIfAborted();
      const model = resolveTierModel("mid", readPersonalConfig()["model-tier"], ctx.modelRegistry);
      const effort = getSupportedThinkingLevels(model).find((level) => level !== "off");
      if (!effort) {
        throw new Error(`${model.provider}/${model.id} 不支持开启推理，请用 /model-tiers 调整 mid。`);
      }
      const retry = SettingsManager.inMemory({ retry: pi.getSettings().retry }).getRetrySettings();
      const stream = ctx.modelRegistry.streamSimple.bind(ctx.modelRegistry);
      const { firstKeptEntryId, tokensBefore, messagesToSummarize, turnPrefixMessages, isSplitTurn, previousSummary } =
        event.preparation;
      const preparation: Preparation = {
        ...event.preparation,
        previousSummary: previousSummary && summaryBody(previousSummary),
        fileOps: { read: new Set(), written: new Set(), edited: new Set() },
      };

      async function summarize(part: Preparation) {
        const result = await compact(
          part,
          model,
          undefined,
          undefined,
          event.customInstructions,
          signal,
          effort,
          stream,
          undefined,
          retry,
        );
        signal.throwIfAborted();
        if (!result.summary.trim() || result.summary.trimEnd().endsWith("**Turn Context (split turn):**")) {
          throw new Error("模型返回了空摘要。");
        }
        return result;
      }

      let result;
      if (isSplitTurn && messagesToSummarize.length && turnPrefixMessages.length) {
        // With empty history Pi returns the formatted turn section, including its separator.
        const [history, prefix] = await Promise.all([
          summarize({ ...preparation, isSplitTurn: false, turnPrefixMessages: [] }),
          summarize({ ...preparation, messagesToSummarize: [], previousSummary: "" }),
        ]);
        result = { summary: history.summary + prefix.summary, usage: combinedUsage(history.usage, prefix.usage) };
      } else {
        result = await summarize(preparation);
      }
      const hint = fileHistory(ctx.sessionManager.getSessionId(), event.branchEntries.at(-1)!.id);
      return {
        compaction: { firstKeptEntryId, tokensBefore, summary: `${result.summary}\n\n${hint}`, usage: result.usage },
      };
    } catch (error) {
      requests.abort();
      if (!event.signal.aborted) {
        const message = `mid 压缩失败：${error instanceof Error ? error.message : String(error)}`;
        if (ctx.hasUI) {
          ctx.ui.notify(message, "error");
        } else {
          console.error(message);
        }
      }
      // Pi falls back to the main model when a handler throws or returns no result.
      return { cancel: true };
    }
  });
}
