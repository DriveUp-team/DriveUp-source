import { useEffect, useState } from "react";
import { useDriveUpApi } from "../api/ApiContext";

const limit = 6;
const maxQueryLength = 80;
const unavailable = { enabled: false, queries: [] as string[] };

function read(key: string | null) {
  if (!key) return unavailable;
  try {
    const stored = localStorage.getItem(key);
    if (!stored) return { enabled: true, queries: [] as string[] };
    const value = JSON.parse(stored);
    if (value.enabled !== true || !Array.isArray(value.queries))
      return unavailable;
    return {
      enabled: true,
      queries: value.queries
        .filter(
          (query: unknown): query is string =>
            typeof query === "string" &&
            query.trim().length > 0 &&
            query.length <= maxQueryLength,
        )
        .slice(0, limit) as string[],
    };
  } catch {
    return unavailable;
  }
}

export function useSearchHistory() {
  const api = useDriveUpApi();
  const source = api.source;
  const scope =
    source.kind === "http" || source.kind === "native"
      ? source.accountScoped
        ? api.getLocalHistoryScope?.()
        : "guest." + source.kind
      : null;
  const key = scope ? "driveup.search-history.v1." + scope : null;
  const [state, setState] = useState(() => ({ key, value: read(key) }));

  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key === key || event.key === null)
        setState({ key, value: read(key) });
    };
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, [key]);

  function write(value: { enabled: boolean; queries: string[] }) {
    if (!key) return;
    localStorage.setItem(key, JSON.stringify(value));
    setState({ key, value });
  }

  return {
    ...(state.key === key ? state.value : read(key)),
    available: Boolean(key),
    setEnabled(enabled: boolean) {
      write({ enabled, queries: [] });
    },
    remember(input: string) {
      const query = input.trim().normalize();
      const current = read(key);
      if (!current.enabled || !query || query.length > maxQueryLength) return;
      try {
        const slug = query.toLowerCase();
        const others = current.queries.filter(
          (item) => item.toLowerCase() !== slug,
        );
        write({ enabled: true, queries: [query, ...others].slice(0, limit) });
      } catch {
        // A device storage error should never stop the destination search.
      }
    },
  };
}
