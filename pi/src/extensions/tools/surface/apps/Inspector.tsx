import { host, mount, signal, Scroll, Text, View } from "nsh";
import { Button, Input } from "nsh/base";

type Snapshot = {
  id: string;
  path: string;
  version: number;
  modified: boolean;
  line: number;
  first: number;
  last: number;
  start: number;
  preview: string[];
  selection?: { kind: "char" | "line" | "block" };
  text: string;
  tooLarge?: boolean;
};

function Inspector() {
  const live = signal<Snapshot | null>(host.params.location);
  const pinned = signal<Snapshot | null>(null);
  const item = () => pinned() ?? live();
  const draft = signal("");
  const busy = signal(false);
  const feedback = signal("");
  const failed = signal(false);
  host.on("nvim.location", (next) => live.set(next));

  function range() {
    const s = item();
    if (!s) return "";
    const lines = s.first === s.last ? `L${s.first}` : `L${s.first}–${s.last}`;
    const kind = s.selection ? { char: "字符选区", block: "块选区", line: "行选区" }[s.selection.kind] : "当前行";
    return `${kind}  ${lines}   ·   v${s.version}${s.modified ? "   ·   未保存" : ""}`;
  }

  function rows() {
    const s = item();
    if (!s) return [];
    return s.preview.map((text, i) => ({
      line: s.start + i,
      text: text.replaceAll("\t", "    "),
      active: s.start + i >= s.first && s.start + i <= s.last,
    }));
  }

  async function submit(attach: boolean) {
    const s = item();
    if (!s || busy()) return;
    const comment = draft();
    busy.set(true);
    failed.set(false);
    feedback.set("");
    try {
      if (attach) {
        const note = await host.call("pi.attach", { id: s.id, comment });
        if (draft() === comment) draft.set("");
        feedback.set(`已加入 Pi 草稿 [#${note.number}]，未发送`);
      } else {
        await host.call("nvim.open", { id: s.id });
        feedback.set(`Neovim 已定位到第 ${s.line} 行`);
      }
    } catch (error) {
      failed.set(true);
      feedback.set(String(error));
    } finally {
      busy.set(false);
    }
  }

  return (
    <View class="flex-1 bg-[#10171f] px-5 py-4 gap-3">
      <View class="flex-row items-center gap-3">
        <View class="flex-1 gap-1">
          <Text class="text-xs font-semibold text-[#65d6c1]">
            {pinned() ? "NEOVIM   /   已固定快照" : "NEOVIM   /   跟随光标"}
          </Text>
          <Text class="text-xl font-bold text-[#f2f6fa]">
            {item()?.path.split("/").pop() || (item() ? "[No Name]" : "等待配对")}
          </Text>
        </View>
        <Button
          onPress={() => {
            if (draft()) {
              pinned.set(live());
              feedback.set("评论已改为引用当前快照，请核对后加入草稿。");
            } else {
              pinned.set(pinned() ? null : live());
              feedback.set("");
            }
            failed.set(false);
          }}
          disabled={!item() || busy() || (!!draft() && (!live() || live()?.id === pinned()?.id))}
          class="rounded-lg bg-[#273647] px-4 py-2 cursor-pointer hover:bg-[#34495d] disabled:opacity-40"
        >
          <Text class="font-semibold text-[#e2ecf6]">
            {draft() ? "改用当前快照" : pinned() ? "继续跟随" : "固定快照"}
          </Text>
        </Button>
      </View>
      <Text class="text-xs text-[#99acc0]">
        {item()?.path || (item() ? "未命名缓冲区" : "在原 Pi 会话运行 /nvim，配对后切到普通缓冲区。")}
      </Text>
      <Scroll class="flex-1 rounded-xl bg-[#192430]" contentClass="py-3">
        <Each of={rows()} key={(r) => r.line}>
          {(row) => (
            <View class={row().active ? "flex-row bg-[#214740] py-1" : "flex-row py-1"}>
              <Text class="w-16 pr-3 text-right text-xs text-[#87a0b8]" style={{ fontFamily: "ui-monospace" }}>
                {String(row().line)}
              </Text>
              <Text class="flex-1 pr-3 text-sm text-[#e2ecf6]" style={{ fontFamily: "ui-monospace" }}>
                {row().text || " "}
              </Text>
            </View>
          )}
        </Each>
        <If when={!!item() && !item()?.preview.length}>
          <Text class="px-4 text-[#f6be6a]">附近内容超过 64 KiB，已略过预览。</Text>
        </If>
      </Scroll>
      <View class="flex-row items-center gap-2">
        <Text class="flex-1 text-sm font-semibold text-[#8be0cc]">{range()}</Text>
        <Button
          onPress={() => submit(false)}
          disabled={!item() || busy()}
          class="cursor-pointer p-2 disabled:opacity-40"
        >
          <Text class="text-sm text-[#b6d7ff]">在 Neovim 定位 ↗</Text>
        </Button>
      </View>
      <View class="flex-row items-center gap-3">
        <Input
          disabled={!item() || busy()}
          placeholder="添加评论（可选）"
          value={draft()}
          onChange={({ value }) => {
            if (value && !pinned()) pinned.set(live());
            draft.set(value);
            failed.set(false);
            feedback.set("");
          }}
          class="flex-1 rounded-lg bg-[#223040] border border-[#394d61] px-3 py-3 text-[#f2f6fa] focus:border-[#65d6c1]"
        />
        <Button
          onPress={() => submit(true)}
          disabled={!item() || !!item()?.tooLarge || busy()}
          class="rounded-lg bg-[#69dbc0] px-4 py-3 cursor-pointer hover:bg-[#88ead2] disabled:opacity-40"
        >
          <Text class="font-bold text-[#112c27]">加入 Pi 草稿</Text>
        </Button>
      </View>
      <Text class={failed() || item()?.tooLarge ? "text-xs text-[#f6be6a]" : "text-xs text-[#99acc0]"}>
        {feedback() ||
          (item()?.tooLarge
            ? "请将选区缩小到 256 行、32 KiB 以内。"
            : item()?.selection
              ? `将引用：${item()?.text.slice(0, 85).replaceAll("\n", " ↵ ")}`
              : "引用当前行或 Neovim 选区。输入评论会自动固定快照。")}
      </Text>
    </View>
  );
}

mount(Inspector);
