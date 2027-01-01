import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { getAgentDir, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { nextTime, type Timing } from "./timing.ts";

interface Task {
  id: string;
  prompt: string;
  timing: Timing;
}

export interface ScheduledTask extends Task {
  nextAt: number;
}

// Keep runnable prompts local: importing a transcript or forking a session must not install its timers.
function save(file: string, tasks: ScheduledTask[]) {
  if (!tasks.length) {
    rmSync(file, { force: true });
    return;
  }
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const data = tasks.map(({ id, prompt, timing }) => ({ id, prompt, timing }));
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify(data), { mode: 0o600 });
  renameSync(temp, file);
}

export function startScheduler(pi: ExtensionAPI, ctx: ExtensionContext) {
  const session = ctx.sessionManager;
  const file =
    session.getSessionFile() && join(getAgentDir(), "schedules", `${encodeURIComponent(session.getSessionId())}.json`);
  const saved: Task[] = file && existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : [];
  const now = Date.now();
  let tasks: ScheduledTask[] = [];
  let timer: NodeJS.Timeout | undefined;
  let running: ScheduledTask | undefined;

  function arm() {
    clearTimeout(timer);
    tasks.sort((a, b) => a.nextAt - b.nextAt);
    const first = tasks[0];
    ctx.ui.setStatus("schedule", first ? `/schedule ${tasks.length}` : undefined);
    if (!first) {
      return;
    }
    // Recheck wall time after sleep and keep long delays within Node's timer range.
    timer = setTimeout(wake, Math.min(first.nextAt - Date.now(), 60_000)).unref();
  }

  function replace(next: ScheduledTask[]) {
    if (file) {
      save(file, next);
    }
    tasks = next;
    arm();
  }

  function wake() {
    const task = tasks[0]!;
    const now = Date.now();
    if (task.nextAt > now) {
      return arm();
    }
    if (!ctx.isIdle()) {
      // Keep due tasks cancellable until the agent settles, including during a manual compaction.
      timer = setTimeout(wake, 1000).unref();
      return;
    }
    try {
      const details = { ...task };
      const nextAt = nextTime(task.timing, now);
      if (nextAt === undefined) {
        replace(tasks.slice(1));
      } else {
        task.nextAt = nextAt;
        running = task;
        arm();
      }
      pi.sendMessage(
        {
          customType: "schedule",
          content: `定时任务 #${task.id} 到期。请立即执行以下提示词：\n${task.prompt}`,
          details,
          display: true,
        },
        { triggerTurn: true, deliverAs: "followUp" },
      );
    } catch (error) {
      ctx.ui.notify(`定时任务 #${task.id} 触发失败：${error}`, "error");
    }
  }

  pi.on("agent_settled", () => {
    // A slow recurring task skips its own overlapping ticks.
    if (running && running.nextAt <= Date.now()) {
      const nextAt = nextTime(running.timing, Date.now());
      if (nextAt !== undefined) {
        running.nextAt = nextAt;
      }
    }
    running = undefined;
    if (tasks.length) {
      arm();
    }
  });
  pi.on("session_shutdown", () => {
    clearTimeout(timer);
    ctx.ui.setStatus("schedule", undefined);
  });

  for (const task of saved) {
    const nextAt = nextTime(task.timing, now);
    if (nextAt !== undefined) {
      tasks.push({ ...task, nextAt });
    }
  }
  if (file && tasks.length < saved.length) {
    save(file, tasks);
    ctx.ui.notify(`已跳过 ${saved.length - tasks.length} 个过期的定时任务。`, "info");
  }
  arm();

  return {
    list: () => tasks.slice(),
    add(prompt: string, timing: Timing) {
      const nextAt = nextTime(timing, Date.now());
      if (nextAt === undefined) {
        throw new Error("没有未来的执行时间，请检查日期和时间规则。");
      }
      const task = { id: randomUUID().slice(0, 8), prompt, timing, nextAt };
      replace([...tasks, task]);
      return task;
    },
    cancel(id: string) {
      const task = tasks.find((item) => item.id === id);
      if (!task) {
        throw new Error(`当前会话没有定时任务 #${id}。`);
      }
      replace(tasks.filter((item) => item !== task));
      return `已取消定时任务 #${id}。`;
    },
  };
}
