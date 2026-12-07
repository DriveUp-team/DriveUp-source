import { ApiError, abortError } from "../api/errors";

type Bridge = {
  postMessage: (message: string) => void;
  onmessage: ((event: { data: string }) => void) | null;
};
declare global {
  interface Window {
    DriveUpNative?: Bridge;
  }
}
export const isNativeApp = () =>
  window.location.origin === "https://appassets.androidplatform.net" &&
  new URLSearchParams(location.search).has("native");
const pending = new Map<
  string,
  {
    resolve: (v: unknown) => void;
    reject: (e: unknown) => void;
    authGeneration: number;
    accountRevision: number | undefined;
  }
>();
let bound: Bridge | undefined;
let navigationAccountRevision: number | undefined;
let authGeneration = 0;

export async function syncNativeNavigationAccount(
  active: boolean,
  signal?: AbortSignal,
) {
  const revision = (navigationAccountRevision ?? 0) + 1;
  navigationAccountRevision = revision;
  const result = await nativeRequest(
    "navigation.account.sync",
    { revision, active },
    signal,
  );
  if (
    !result ||
    typeof result !== "object" ||
    !("revision" in result) ||
    result.revision !== revision
  )
    throw new Error("앱의 이전 안내를 정리하지 못했어요.");
}

export function nativeRequest(
  action: string,
  payload: unknown = {},
  signal?: AbortSignal,
): Promise<unknown> {
  const bridge = window.DriveUpNative;
  if (!bridge)
    return Promise.reject(
      new ApiError(
        "not_configured",
        "앱 연결 기능을 사용할 수 없어요. Android System WebView를 업데이트해 주세요.",
      ),
    );
  if (bound !== bridge) {
    bound = bridge;
    bridge.onmessage = (event) => {
      let m;
      try {
        m = JSON.parse(event.data);
      } catch {
        return;
      }
      const p = pending.get(m.id);
      if (p) {
        if (m.ok) p.resolve(m.data);
        else {
          if (
            m.status === 401 &&
            p.authGeneration === authGeneration &&
            p.accountRevision === navigationAccountRevision
          )
            window.dispatchEvent(new Event("driveup-auth-expired"));
          p.reject(
            new ApiError(
              m.status ? "http" : "network",
              m.error || "서버 연결을 확인해 주세요.",
              { status: m.status },
            ),
          );
        }
      }
    };
  }
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError());
    if (action === "auth.begin" || action === "auth.signOut") authGeneration++;
    const id = crypto.randomUUID();
    const clean = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", cancel);
      pending.delete(id);
    };
    const cancel = () => {
      clean();
      reject(abortError());
    };
    const timer = setTimeout(
      () => {
        clean();
        reject(new ApiError("network", "응답이 지연돼요. 다시 시도해 주세요."));
      },
      action === "auth.begin" ? 620000 : 75000,
    );
    pending.set(id, {
      authGeneration,
      accountRevision: navigationAccountRevision,
      resolve: (v) => {
        clean();
        resolve(v);
      },
      reject: (e) => {
        clean();
        reject(e);
      },
    });
    signal?.addEventListener("abort", cancel, { once: true });
    try {
      bridge.postMessage(
        JSON.stringify({
          id,
          action,
          payload,
          account_revision: navigationAccountRevision,
        }),
      );
    } catch (e) {
      clean();
      reject(e);
    }
  });
}
export function openNative(
  action: "map" | "connection" | "preferences" | "growth" | "download",
) {
  return nativeRequest(`open.${action}`);
}
