import { useState } from "react";
import { Check, ChevronRight, History as HistoryIcon } from "lucide-react";
import type { DesignConnection } from "@pi-design/react/client";
import type { State } from "@pi-design/react/protocol";

const scope = "This session’s design data only. Source code is excluded.";

export function History({
  history,
  connection,
  pending,
}: {
  history: State["history"];
  connection: DesignConnection;
  pending: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  if (!history) {
    return null;
  }
  return (
    <section className="layers-history" aria-label="Design history">
      <button
        className="layers-history-toggle"
        aria-expanded={expanded}
        title={scope}
        onClick={() => setExpanded(!expanded)}
      >
        <HistoryIcon size={14} />
        Design history
        <ChevronRight size={14} />
      </button>
      {expanded && (
        <>
          <p>{scope}</p>
          <div className="layers-snapshots">
            {[...history.entries].reverse().map((entry) => {
              const current = entry.id === history.current;
              return (
                <button
                  key={entry.id}
                  aria-current={current ? "step" : undefined}
                  title={`${current ? "Current" : "Restore"} · ${entry.summary}`}
                  disabled={pending || current}
                  onClick={() => void connection.restoreSnapshot(entry.id)}
                >
                  <Check size={13} />
                  <span>{entry.summary}</span>
                  <code>r{entry.id}</code>
                </button>
              );
            })}
          </div>
        </>
      )}
    </section>
  );
}
