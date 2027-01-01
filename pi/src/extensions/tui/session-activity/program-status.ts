import { formatProgramStatus, ProcessTerminal, type ProgramStatus, type Terminal } from "@earendil-works/pi-tui";

/** Pi owns the root record. Only address our child, including when clearing it. */
function questionRecord(count: number): string {
  const status: ProgramStatus = count
    ? { state: "blocked", kind: "question", message: `${count} Question(s)` }
    : { state: "clear" };
  return formatProgramStatus(status).replace("7501;", "7501;id=questions:");
}

export class QuestionReporter {
  private count = 0;
  private terminal?: ProcessTerminal;
  private detach?: () => void;

  public attach(terminal: Terminal): void {
    if (this.terminal || !(terminal instanceof ProcessTerminal)) {
      return;
    }
    this.terminal = terminal;

    // stop() clears the whole tree. Pi replays the root here after negotiating
    // OSC 7501 on start(), including after a suspend or a renderer switch.
    const replay = terminal["writeProgramStatus"];
    const replayWithQuestions = () => {
      replay.call(terminal);
      this.report();
    };
    terminal["writeProgramStatus"] = replayWithQuestions;
    this.detach = () => {
      if (terminal["writeProgramStatus"] === replayWithQuestions) {
        terminal["writeProgramStatus"] = replay;
      }
    };
  }

  public update(count: number): void {
    if (this.count === count) {
      return;
    }
    this.count = count;
    this.report();
    if (!count) {
      this.detach?.();
      this.detach = undefined;
      this.terminal = undefined;
    }
  }

  private report(): void {
    if (this.terminal?.["programStatusSupported"]) {
      this.terminal.write(questionRecord(this.count));
    }
  }
}
