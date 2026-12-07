import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useDriveUpApi } from "../api/ApiContext";
import { nativeRequest } from "../lib/native";
import {
  isHistoryId,
  newTripHistoryId,
  TripHistoryStore,
  type TripHistoryInput,
  type TripHistoryReward,
} from "../lib/tripHistory";

export function useTripHistory() {
  const api = useDriveUpApi();
  const [sessionKey] = useState(() => "session." + newTripHistoryId());
  const [nativeKey, setNativeKey] = useState("native:pending");
  const latestNative = useRef(nativeKey);
  const native = api.source.kind === "native" && !api.source.accountScoped;
  useEffect(() => {
    if (!native) return;
    const abort = new AbortController();
    let version = 0;
    const set = (key: string) => {
      latestNative.current = key;
      setNativeKey(key);
    };
    const resolve = (e?: Event) => {
      const request = ++version;
      const announced = (
        e as CustomEvent<{ historyScope?: unknown }> | undefined
      )?.detail?.historyScope;
      if (isHistoryId(announced)) {
        set("native." + announced);
        return;
      }
      nativeRequest("history.scope", {}, abort.signal)
        .then((value) => {
          if (abort.signal.aborted || request !== version) return;
          const id = (value as { id?: unknown } | null)?.id;
          set(isHistoryId(id) ? "native." + id : sessionKey);
        })
        .catch(() => {
          if (!abort.signal.aborted && request === version) set(sessionKey);
        });
    };
    resolve();
    window.addEventListener("driveup-native-resume", resolve);
    return () => {
      abort.abort();
      window.removeEventListener("driveup-native-resume", resolve);
    };
  }, [native, sessionKey]);

  const account =
    (api.source.kind === "http" || api.source.kind === "native") &&
    api.source.accountScoped;
  const accountKey = account ? api.getLocalHistoryScope?.() : null;
  const scopeKey = native
    ? nativeKey
    : api.source.kind === "mock"
      ? "mock"
      : accountKey || sessionKey;
  const loading = native && scopeKey === "native:pending";
  const sessionOnly = scopeKey.startsWith("session.");
  const store = useMemo(
    () =>
      new TripHistoryStore(
        scopeKey,
        sessionOnly || loading ? null : () => window.localStorage,
      ),
    [scopeKey, sessionOnly, loading],
  );
  const activeStore = useRef<TripHistoryStore | null>(null);
  useLayoutEffect(() => {
    activeStore.current = store;
    return () => {
      activeStore.current = null;
    };
  }, [store]);
  const state = useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getSnapshot,
  );

  // A callback captured by an old guide/receipt must not write into a new
  // account, a reconfigured native connection or an unmounted app.
  const current = useCallback(
    () =>
      activeStore.current === store &&
      !loading &&
      (!native || latestNative.current === scopeKey) &&
      (!account || api.getLocalHistoryScope?.() === accountKey),
    [api, account, accountKey, native, scopeKey, store, loading],
  );
  const saveTrip = useCallback(
    (trip: TripHistoryInput) => current() && store.saveTrip(trip),
    [current, store],
  );
  const saveReward = useCallback(
    (id: string, receipt: TripHistoryReward) =>
      current() && store.saveReward(id, receipt),
    [current, store],
  );
  return {
    ...state,
    scopeKey,
    sessionOnly,
    loading,
    refresh: store.refresh,
    saveTrip,
    saveReward,
  };
}
