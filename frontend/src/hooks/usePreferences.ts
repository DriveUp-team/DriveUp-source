import { useCallback, useEffect, useRef, useState } from "react";
import { useDriveUpApi } from "../api/ApiContext";
import { isAbortError, toApiError, type ApiError } from "../api/errors";
import { LatestRequest } from "../lib/latestRequest";
import type { Preferences } from "../types/driveUp";
import { isNativeApp } from "../lib/native";
import { parsePreferences } from "../api/http/contract";

export type PreferencesState =
  | { status: "loading" }
  | { status: "success"; data: Preferences }
  | { status: "error"; error: ApiError };

/** Server defaults plus local edits for preview profiles. */
export function usePreferences() {
  const api = useDriveUpApi();
  const accountScoped =
    (api.source.kind === "http" || api.source.kind === "native") &&
    api.source.accountScoped;
  const localStorageKey =
    !accountScoped && (!isNativeApp() || api.source.kind === "mock")
      ? `driveup.preferences.${api.source.kind}`
      : null;
  const [state, setState] = useState<PreferencesState>({ status: "loading" });
  const latest = useRef(new LatestRequest());

  const load = useCallback(async () => {
    const req = latest.current.start();
    setState({ status: "loading" });
    try {
      let data = await api.getPreferences({ signal: req.signal });
      if (localStorageKey) {
        try {
          const saved = localStorage.getItem(localStorageKey);
          if (saved) data = parsePreferences(JSON.parse(saved));
        } catch {
          /* A broken/local storage value must not block server defaults. */
        }
      }
      if (req.isCurrent()) setState({ status: "success", data });
    } catch (e) {
      if (!req.isCurrent() || isAbortError(e)) return;
      setState({ status: "error", error: toApiError(e) });
    } finally {
      req.finish();
    }
  }, [api, localStorageKey]);

  useEffect(() => {
    const req = latest.current;
    load();
    window.addEventListener("driveup-native-resume", load);
    return () => {
      req.cancel();
      window.removeEventListener("driveup-native-resume", load);
    };
  }, [load]);

  return {
    state,
    reload: () => {
      if (!latest.current.pending) return load();
    },
    applyReplay: (data: Preferences) => {
      latest.current.cancel();
      setState({ status: "success", data });
    },
    saveLocal: async (data: Preferences) => {
      const valid = parsePreferences(data);
      if (accountScoped) {
        if (!api.savePreferences)
          throw new Error("계정 성향 저장이 연결되지 않았습니다.");
        const req = latest.current.start();
        try {
          const saved = await api.savePreferences(valid, {
            signal: req.signal,
          });
          if (!req.isCurrent())
            throw new DOMException("계정 요청이 변경됐습니다.", "AbortError");
          setState({ status: "success", data: saved });
        } finally {
          req.finish();
        }
        return;
      }
      if (localStorageKey)
        localStorage.setItem(localStorageKey, JSON.stringify(valid));
      latest.current.cancel();
      setState({ status: "success", data: valid });
    },
  };
}
