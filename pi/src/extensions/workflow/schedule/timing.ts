import { Cron } from "croner";

const units = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 };

export type Timing =
  | { kind: "once"; at: number }
  | { kind: "every"; amount: number; unit: keyof typeof units; start: number }
  | { kind: "cron"; expression: string };

export function parseTiming(action: "after" | "at" | "every" | "cron", time: string, now: number): Timing {
  switch (action) {
    case "after":
    case "every": {
      const match = /^([1-9]\d*)([smhd])$/.exec(time);
      if (!match) {
        throw new Error("时长需要正整数和单位 s、m、h 或 d，例如 10m。");
      }
      const amount = Number(match[1]);
      const unit = match[2] as keyof typeof units;
      const at = now + amount * units[unit];
      if (!Number.isFinite(new Date(at).getTime())) {
        throw new Error("时长超出支持的日期范围。");
      }
      return action === "after" ? { kind: "once", at } : { kind: "every", amount, unit, start: now };
    }
    case "at": {
      const at = Date.parse(time);
      if (
        !/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d)?(?:Z|[+-]\d\d:\d\d)?$/.test(time) ||
        !Number.isFinite(at) ||
        new Date(time.slice(0, 10)).toISOString().slice(0, 10) !== time.slice(0, 10)
      ) {
        throw new Error("请提供有效的 ISO 8601 日期和时间，例如 2030-05-01T09:30。");
      }
      return { kind: "once", at };
    }
    case "cron": {
      if (time.split(/\s+/).length !== 5) {
        throw new Error("请使用五段 cron 表达式，例如 0 9 * * 1-5。");
      }
      return { kind: "cron", expression: time };
    }
  }
}

/** Resume strictly after now, keeping fixed intervals aligned with their creation time. */
export function nextTime(timing: Timing, now: number): number | undefined {
  switch (timing.kind) {
    case "once": {
      return timing.at > now ? timing.at : undefined;
    }
    case "every": {
      const interval = timing.amount * units[timing.unit];
      const step = Math.max(1, Math.floor((now - timing.start) / interval) + 1);
      return timing.start + step * interval;
    }
    case "cron": {
      return new Cron(timing.expression, { mode: "5-part" }).nextRun(new Date(now))?.getTime();
    }
  }
}
