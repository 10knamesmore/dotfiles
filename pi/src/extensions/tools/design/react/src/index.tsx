import { useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { DesignContext, useDesign } from "./context.js";
import { RuntimeBridge } from "./bridge.js";
import { editorEnvironment } from "./environment.js";
import type { DesignData, Mode, ParameterValue } from "./types.js";

export { Editable } from "./editable.js";
export type { DesignData, Parameter, ParameterValue } from "./types.js";

export function DesignProvider({ data, children }: { data: DesignData; children: ReactNode }) {
  const [design, setData] = useState(data);
  useEffect(() => {
    if (editorEnvironment) {
      return;
    }
    setData(data);
    const update = (event: Event) => setData((event as CustomEvent<DesignData>).detail);
    window.addEventListener("pi-design:data", update);
    return () => window.removeEventListener("pi-design:data", update);
  }, [data]);
  const [mode, setMode] = useState<Mode>("select");
  const [selected, setSelected] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const value = useMemo(
    () => ({
      data: design,
      setData,
      environment: editorEnvironment,
      mode,
      setMode,
      selected,
      setSelected,
      editing,
      setEditing,
    }),
    [design, mode, selected, editing],
  );

  return (
    <DesignContext.Provider value={value}>
      {children}
      {editorEnvironment && <RuntimeBridge />}
    </DesignContext.Provider>
  );
}

export function useParameters<T extends Record<string, ParameterValue> = Record<string, ParameterValue>>(): T {
  const { data } = useDesign();
  return useMemo(
    () => Object.fromEntries(Object.entries(data.parameters).map(([name, parameter]) => [name, parameter.value])) as T,
    [data.parameters],
  );
}
