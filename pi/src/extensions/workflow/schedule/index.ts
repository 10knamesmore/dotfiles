import { Text } from "@dotfiles/pi-ui/components";
import { plainText, sanitizeFooterText } from "@dotfiles/pi-ui/status-format";
import { messageView, nameTint, resultText, toolView } from "@dotfiles/pi-ui/tool-view";
import { truncateHead, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type, type Static } from "typebox";
import { onPeerStart } from "../../session/sessions/role.js";
import { startScheduler, type ScheduledTask } from "./scheduler.js";
import { parseTiming } from "./timing.js";

const actions = ["after", "at", "every", "cron", "list", "cancel"] as const;
const parameters = Type.Object(
  {
    action: Type.Enum(actions, { type: "string" }),
    time: Type.Optional(
      Type.String({
        description:
          "after/every: positive integer with unit s, m, h or d (10m). at: ISO date and time (2030-05-01T09:30, local unless offset supplied). cron: five local-time fields (0 9 * * 1-5).",
      }),
    ),
    prompt: Type.Optional(Type.String({ description: "What to do at each trigger. Omit scheduling instructions." })),
    id: Type.Optional(Type.String({ description: "Task ID from list, for cancel." })),
  },
  { additionalProperties: false },
);

const localTime = new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeStyle: "medium" });
const zone = localTime.resolvedOptions().timeZone;

function describe({ id, timing, nextAt, prompt }: ScheduledTask): string {
  let rule: string;
  if (timing.kind === "once") {
    rule = "单次";
  } else if (timing.kind === "every") {
    rule = `每 ${timing.amount}${timing.unit}`;
  } else {
    rule = timing.expression;
  }
  const next = nextAt <= Date.now() ? "等待会话空闲" : localTime.format(nextAt);
  return `#${id}  ${next}  ·  ${rule}  ·  ${sanitizeFooterText(prompt)}`;
}

function list(tasks: ScheduledTask[]) {
  const clock = `本机时间 ${localTime.format(Date.now())} (${zone})`;
  return `${clock}\n${tasks.length ? tasks.map(describe).join("\n") : "当前会话没有定时任务。"}`;
}

export default function schedule(pi: ExtensionAPI) {
  const renderer = toolView<Static<typeof parameters>, undefined>(pi, ({ args, result, theme, isError }) => ({
    name: "Schedule",
    nameStyle: nameTint(theme, "accent"),
    subject: sanitizeFooterText([args.action, args.time, args.id].filter(Boolean).join(" ")),
    body: result && Text({ children: theme.fg(isError ? "error" : "text", plainText(resultText(result))) }),
  }));
  pi.registerToolRenderer((name, next) => (name === "schedule" ? renderer : next()));
  pi.registerMessageRenderer(
    "schedule",
    messageView<ScheduledTask>(pi, (message, _expanded, theme) => {
      const { id, nextAt, prompt } = message.details!;
      return {
        name: "定时任务",
        nameStyle: nameTint(theme, "customMessageLabel"),
        subject: `#${id}`,
        status: theme.fg("muted", localTime.format(nextAt)),
        body: Text({ children: plainText(prompt) }),
      };
    }),
  );

  onPeerStart(pi, (ctx) => {
    if (!ctx.hasUI) {
      return;
    }
    const scheduler = startScheduler(pi, ctx);

    pi.registerTool({
      name: "schedule",
      label: "定时任务",
      description:
        "Schedule a prompt in this session. after/at run once; every repeats at a fixed interval; cron repeats by calendar. These require time and prompt. list shows local time and active tasks; cancel takes id. Runs wait for idle. Reopening this session skips missed times. Output limited to 2000 lines or 50 KB.",
      promptSnippet: "Schedule, list or cancel prompts in the current session",
      promptGuidelines: [
        "Use schedule only for user-requested scheduling. A scheduled prompt is a request to do the work now; do not schedule it again.",
      ],
      parameters,
      executionMode: "sequential",
      async execute(_callId, { action, time, prompt, id }, signal) {
        signal?.throwIfAborted();
        let text: string;
        if (action === "list") {
          text = list(scheduler.list());
        } else if (action === "cancel") {
          if (!id) {
            throw new Error("取消任务需要 id，可用 list 查询。");
          }
          text = scheduler.cancel(id.replace(/^#/, ""));
        } else {
          if (!time?.trim() || !prompt?.trim()) {
            throw new Error("创建定时任务需要 time 和 prompt。");
          }
          const task = scheduler.add(prompt.trim(), parseTiming(action, time.trim(), Date.now()));
          const scope = ctx.sessionManager.getSessionFile() ? "已保存到当前会话" : "临时会话，关闭后失效";
          text = `${scope}，下次执行时间 (${zone})：\n${describe(task)}`;
        }
        const { content, truncated } = truncateHead(text);
        return {
          content: [{ type: "text", text: truncated ? `${content}\n输出已截断，可用 /schedule 查看任务。` : content }],
          details: undefined,
        };
      },
    });

    pi.registerCommand("schedule", {
      description: "查看当前会话的定时任务，选择任务取消，或输入 /schedule cancel <id>",
      getArgumentCompletions(prefix) {
        const items = [
          { value: "list", label: "list", description: "列出定时任务" },
          ...scheduler.list().map((task) => ({
            value: `cancel ${task.id}`,
            label: `cancel ${task.id}`,
            description: sanitizeFooterText(task.prompt),
          })),
        ];
        return items.filter(({ value }) => value.startsWith(prefix));
      },
      async handler(args, command) {
        const { ui } = command;
        const input = args.trim();
        const tasks = scheduler.list();
        let id: string;
        if (!input && tasks.length) {
          const rows = tasks.map(describe);
          const selected = await ui.select(`定时任务 · ${zone} · 选择后可取消`, rows);
          if (!selected) {
            return;
          }
          const task = tasks[rows.indexOf(selected)]!;
          if (!(await ui.confirm(`取消定时任务 #${task.id}？`, sanitizeFooterText(task.prompt)))) {
            return;
          }
          id = task.id;
        } else if (!input || input === "list") {
          return ui.notify(list(tasks), "info");
        } else {
          const match = /^cancel\s+#?(\S+)$/.exec(input);
          if (!match) {
            return ui.notify("用法：/schedule 或 /schedule cancel <id>", "warning");
          }
          id = match[1]!;
        }
        try {
          ui.notify(scheduler.cancel(id), "info");
        } catch (error) {
          ui.notify(error instanceof Error ? error.message : String(error), "error");
        }
      },
    });
  });
}
