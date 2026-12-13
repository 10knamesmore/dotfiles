declare function useFile(path: string): string;
declare function useJson<T = unknown>(path: string): T;

type LiveData<T> = { value: T | undefined; error: string | null };
declare function useLiveFile(path: string): LiveData<string>;
declare function useLiveJson<T = unknown>(path: string): LiveData<T>;
declare function useLog(
  path: string,
  options?: { lines?: number; follow?: boolean },
): LiveData<string[]> & { truncated: boolean };

type NvimLocation = {
  path: string;
  line: number;
  modified: boolean;
  selection?:
    { kind: "line"; anchor: number } | { kind: "char" | "block"; anchor: number; start_col: number; end_col: number };
};
declare function useNvimLocation(): NvimLocation | null;
