import type { ActionScope } from "@dotfiles/pi-ui/actions";
import { CopyButton, Frame, Source } from "@dotfiles/pi-ui/components";
import type { ReplyBlock } from "@dotfiles/pi-ui/prompt-editor";

export function ordinaryCode(text: string, language: string, scope: ActionScope): ReplyBlock {
  const { theme } = scope.host;
  const frame = (
    <Frame theme={theme} title={language} button={<CopyButton scope={scope} text={text} />}>
      <Source text={text} theme={theme} language={language} sourceId={scope.id} />
    </Frame>
  );
  return Object.assign(frame, { copyRenderedText: () => text });
}
