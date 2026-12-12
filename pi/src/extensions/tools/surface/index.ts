import { execFile } from "node:child_process";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { getAgentDir, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { hyperlink, Text, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { NEOVIM_LOCATION_CHANGED, PROMPT_EDITOR_CONFIGURE, type PromptEditorApi } from "@dotfiles/pi-ui/prompt-editor";
import { readSource, Session } from "./session.js";

const inspector = fileURLToPath(new URL("./apps/Inspector.tsx", import.meta.url));
const guide = fileURLToPath(new URL("./README.md", import.meta.url));
type Link = Awaited<ReturnType<Session["link"]>>;

async function launch(url: string) {
  const rex = process.env.TERM_PROGRAM === "rex";
  if (!rex && process.platform !== "darwin") throw new Error("请从 Mac 上的 Rex 打开 Surface 链接");
  await promisify(execFile)(rex ? "rex" : "tlink", ["open", url], { cwd: "/", timeout: 15000 });
}

export default function surface(pi: ExtensionAPI) {
  let current: Session | undefined;
  let editor: PromptEditorApi | undefined;
  let ui: ExtensionContext["ui"] | undefined;
  pi.events.on(PROMPT_EDITOR_CONFIGURE, (value) => {
    editor = value as PromptEditorApi;
  });
  pi.events.on(NEOVIM_LOCATION_CHANGED, () => current?.locationChanged());
  pi.on("session_start", async (_, ctx) => {
    if (ctx.mode !== "tui") return;
    ui = ctx.ui;
    const session = new Session(
      pi,
      join(getAgentDir(), "surfaces"),
      ctx.sessionManager.getSessionId(),
      () => editor,
      (error) => {
        if (current === session) ctx.ui.notify(`Surface: ${error}`, "warning");
      },
    );
    current = session;
    await session.resume();
  });
  pi.on("session_shutdown", async () => {
    const session = current;
    current = undefined;
    ui = undefined;
    editor = undefined;
    await session?.close();
  });

  async function publish(
    ctx: ExtensionContext,
    options: { path?: string; title?: string; neovim?: boolean },
    manual = false,
  ) {
    const session = current;
    if (!session) throw new Error("Surface 需要交互式 Pi 会话");
    const path = options.path ? resolve(ctx.cwd, options.path) : inspector;
    if (!path.endsWith(".tsx")) throw new Error("请指定单文件 NSH .tsx 应用");
    const title = (options.title?.trim() || (options.path ? basename(path, ".tsx") : "Neovim Inspector"))
      .replace(/\p{Cc}/gu, " ")
      .slice(0, 96);
    const neovim = !options.path || !!options.neovim;
    const { source } = await readSource(path);
    if (
      neovim &&
      !manual &&
      !(await ctx.ui.confirm(
        `允许 ${title} 使用配对的 Neovim？`,
        "此应用及其后续更新可读取当前行、选区和附近未保存的代码，跳转到快照位置，并向本会话草稿添加批注。",
      ))
    ) {
      throw new Error("用户未授权 Neovim");
    }
    return session.link(await session.create(source, { title, neovim }));
  }

  function card(link: Link) {
    pi.appendEntry("pi-surface", link);
  }
  pi.registerEntryRenderer<Link>("pi-surface", ({ data }, { expanded }, theme) => {
    if (!data || !data.url.startsWith("tlink://surface/")) return new Text("Surface 不可用", 0, 0);
    const label = `↗ 打开 ${data.title}`;
    return {
      render(width) {
        const row = hyperlink(theme.fg("accent", theme.underline(truncateToWidth(label, width))), data.url);
        return expanded ? [row, theme.fg("dim", truncateToWidth(data.path, width))] : [row];
      },
      invalidate() {},
      handleMouse(event) {
        if (event.y !== 0 || event.x >= visibleWidth(label) || event.button !== "left") return;
        if (event.type === "click") {
          void current
            ?.link(data.id)
            .then(({ url }) => launch(url))
            .catch((err) => ui?.notify(String(err), "error"));
        }
        return { handled: true };
      },
    };
  });

  pi.registerCommand("surface", {
    description: "打开 Neovim Inspector，或 /surface <应用 ID | 文件.tsx | list>",
    async handler(args, ctx) {
      if (!current) throw new Error("Surface 需要交互式 Pi 会话");
      const arg = args.trim();
      if (arg === "list") {
        const list = current.inspect().map(({ id, title, status }) => `${id}  ${title} · ${status}`);
        ctx.ui.notify(list.join("\n") || "当前会话还没有 Surface", "info");
        return;
      }
      const link =
        !arg || arg === "inspector"
          ? await publish(ctx, {}, true)
          : arg.endsWith(".tsx")
            ? await publish(ctx, { path: arg })
            : await current.link(arg);
      card(link);
      await launch(link.url).catch((err) => ctx.ui.notify(`请点击打开链接：${String(err)}`, "warning"));
    },
  });

  const parameters = Type.Object(
    {
      path: Type.Optional(Type.String({ minLength: 1 })),
      title: Type.Optional(Type.String({ maxLength: 96 })),
      neovim: Type.Optional(
        Type.Boolean({ description: "Request paired Neovim snapshots, navigation and draft annotations." }),
      ),
      inspect: Type.Optional(Type.Boolean()),
    },
    { additionalProperties: false },
  );
  pi.registerTool<typeof parameters, { link?: Link }>({
    name: "surface",
    label: "Surface",
    description: `Publish a standalone NSH app for the user's Mac. Read ${guide} for the TSX contract. Pass a .tsx path or omit it for Neovim Inspector. The returned App.tsx is live: edit it to update the window. Set inspect to list apps and load errors.`,
    parameters,
    async execute(_, input, _signal, _update, ctx) {
      if (!current) throw new Error("Surface 需要交互式 Pi 会话");
      if (input.inspect) return { content: [{ type: "text", text: JSON.stringify(current.inspect()) }], details: {} };
      const link = await publish(ctx, input);
      card(link);
      return { content: [{ type: "text", text: JSON.stringify(link) }], details: { link } };
    },
    renderResult(result) {
      const link = result.details?.link;
      return new Text(link ? link.path : result.content.map((p) => (p.type === "text" ? p.text : "")).join("\n"), 0, 0);
    },
  });
}
