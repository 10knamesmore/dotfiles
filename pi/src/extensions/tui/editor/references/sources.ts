import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { ArrayResults } from "@dotfiles/pi-ui/picker/results";
import type { Filter, Row, Source as PickerSource } from "@dotfiles/pi-ui/picker/types";
import { errorText } from "@dotfiles/pi-ui/picker/preview";
import { sanitizeFooterText as clean } from "@dotfiles/pi-ui/status-format";
import { isPi, type Sessions } from "../../../session/sessions/ui/provider.ts";
import type { LiveReferences } from "./all.ts";
import type { FileTarget } from "./project/preview.ts";
import type { Row as RecordMatch } from "./search.ts";
import type { Candidate, Provider } from "./types.ts";

export type Reference =
  { key: string; item: Candidate; file?: never } | { key: string; file: FileTarget; item?: never };

const labels = { all: "All", neovim: "Neovim", git: "Git", rex: "Rex", pi: "Pi" };

function filters(providers: Provider[], scoped: boolean): Filter[] {
  return providers.flatMap(({ source, types }) =>
    types
      .filter((type) => !scoped || type !== "session")
      .map((type) => ({ type, label: labels[source], target: source === "pi" ? source : undefined })),
  );
}

function display(providers: Provider[]) {
  const refs = new WeakMap<Candidate, Reference>();
  return ({ item, key, match }: RecordMatch): Row<Reference> => {
    let ref = refs.get(item);
    if (!ref) {
      ref = { key, item };
      refs.set(item, ref);
    }
    const style = providers.find((provider) => provider.source === item.provider)?.highlight;
    return {
      ref,
      match,
      source: labels[item.provider],
      type: item.type,
      name: item.name,
      detail: item.detail,
      status: item.status,
      columns: item.columns,
      highlight: typeof style === "function" ? style(item) : style,
    };
  };
}

export function liveSources(live: LiveReferences, providers: Provider[]): PickerSource<Reference>[] {
  const row = display(providers);
  return (["all", "neovim", "git", "rex"] as const).map((id) => {
    const members = providers.filter((p) => id === "all" || p.source === id);
    return {
      id,
      label: labels[id],
      headers: id === "all" ? undefined : members[0]?.headers,
      filters: () => filters(members, false),
      query(request, publish) {
        const results = new ArrayResults(request, publish, row);
        live.query(
          id,
          request.text,
          request.filter,
          request.signal,
          request.paused,
          (records, complete, notice, live) => {
            const current = request.current();
            const follow = current?.item?.type === "cursor" || current?.item?.type === "selection";
            results.update(
              records,
              { complete, notice, error: !records.length ? notice : undefined },
              live && !follow ? current : request.anchor(),
            );
          },
        );
        return results;
      },
    };
  });
}

export function sessionSource(live: LiveReferences, sessions: Sessions): PickerSource<Reference> {
  const row = display([sessions]);
  let refresh = false;
  return {
    id: "pi",
    label: labels.pi,
    headers: sessions.headers,
    filters: (scope) => filters([sessions], !!scope),
    refresh() {
      refresh = true;
    },
    query(request, publish) {
      const { signal, text, filter, scope } = request;
      const results = new ArrayResults(request, publish, row);
      const session = isPi(scope?.item) ? scope.item.hit.session : undefined;
      let notice: string | undefined;
      if (session) {
        notice = ` › 当前分支 · ${clean(session.sessionId)}`;
      } else if (filter !== "session" && (filter || text)) {
        notice = ` · ${sessions.limits}`;
      }
      const load = refresh ? live.reload("pi", signal) : live.ready("pi");
      refresh = false;
      const run = async () => {
        let records: RecordMatch[] | undefined;
        await load;
        if (text) {
          await delay(210, undefined, { signal });
        }
        let first = true;
        while (!signal.aborted) {
          try {
            if (!first) {
              await live.poll("pi", signal);
            }
            signal.throwIfAborted();
            const next = await sessions.rows(session, text, filter, signal);
            if (!isDeepStrictEqual(records, next)) {
              records = next;
              results.update(records, { complete: true, notice }, session ? request.anchor() : request.current());
            }
          } catch (error) {
            if (signal.aborted) {
              return;
            }
            results.update(records ?? [], { complete: true, notice, error: errorText(error) });
            records = undefined;
          }
          first = false;
          do {
            await delay(2000, undefined, { signal });
          } while (request.paused());
        }
      };
      void run().catch((error) => {
        if (!signal.aborted) {
          results.update([], { complete: true, error: errorText(error) });
        }
      });
      return results;
    },
  };
}

export function openSession(ref: Reference) {
  if (isPi(ref.item)) {
    return { source: "pi", focus: ref.item.hit.message ? ref : undefined };
  }
  return undefined;
}
