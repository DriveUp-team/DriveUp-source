import { StrictMode, useEffect, useRef, useState } from "react";
import type { Root } from "react-dom/client";
import App from "../App";
import { Welcome } from "../components/AppScreens";
import { DriveUpApiProvider } from "../api/ApiContext";
import type { DriveUpApi } from "../api/types";
import { createNativeMemberApi } from "../api/nativeMemberApi";
import { nativeRequest, syncNativeNavigationAccount } from "../lib/native";

export function parseNativeLogin(value: unknown) {
  const v = value as Record<string, unknown> | null;
  if (!v || typeof v.enabled !== "boolean" || typeof v.signed_in !== "boolean")
    throw Error("로그인 상태를 확인하지 못했어요.");
  return {
    enabled: v.enabled,
    signedIn: v.enabled && v.signed_in,
    scope:
      typeof v.history_scope === "string" &&
      /^[a-zA-Z0-9_-]{1,100}$/.test(v.history_scope)
        ? v.history_scope
        : null,
  };
}

export function NativeAuthRoot({ nativeApi }: { nativeApi: DriveUpApi }) {
  const [api, setApi] = useState<DriveUpApi | null>(null);
  const [legacy, setLegacy] = useState(false);
  const [busy, setBusy] = useState(true);
  const [loginPhase, setLoginPhase] = useState<"browser" | "verify" | null>(
    null,
  );
  const [notice, setNotice] = useState("");
  const [epoch, setEpoch] = useState(0);
  const generation = useRef(0);
  const mounted = useRef(false);
  const pending = useRef<AbortController | null>(null);
  function invalidateSession() {
    generation.current++;
    pending.current?.abort();
    pending.current = null;
    setApi(null);
    setBusy(false);
    setLoginPhase(null);
    setNotice("로그인이 만료됐어요. 다시 로그인해 주세요.");
  }
  async function enter(
    status: ReturnType<typeof parseNativeLogin>,
    serial: number,
    signal: AbortSignal,
  ) {
    const current = () =>
      mounted.current && !signal.aborted && serial === generation.current;
    if (!status.signedIn || !current()) return;
    const continued = (await nativeRequest("auth.continue", {}, signal)) as {
      ready?: boolean;
    };
    if (!current()) return;
    if (continued?.ready !== true)
      throw Error("회원 연결을 확인하지 못했어요.");
    await syncNativeNavigationAccount(true, signal);
    if (!current()) return;
    const capabilities = (await nativeRequest("status", {}, signal)) as {
      member_navigation?: boolean;
    };
    if (capabilities?.member_navigation !== true)
      throw Error(
        "길안내 서비스에 연결하지 못했어요. 잠시 후 다시 로그인해 주세요.",
      );
    if (!current()) return;
    setApi(
      createNativeMemberApi(
        () => mounted.current && generation.current === serial,
        status.scope,
      ),
    );
    setEpoch(serial);
    setNotice("");
  }
  useEffect(() => {
    mounted.current = true;
    const serial = ++generation.current;
    const controller = new AbortController();
    pending.current = controller;
    void nativeRequest("auth.status", {}, controller.signal)
      .then(parseNativeLogin)
      .then((status) => {
        if (
          !mounted.current ||
          controller.signal.aborted ||
          serial !== generation.current
        )
          return;
        if (status.enabled) return enter(status, serial, controller.signal);
        if (import.meta.env.DEV) setLegacy(true);
        else
          setNotice(
            "로그인 서비스에 연결할 수 없어요. 잠시 후 다시 시도해 주세요.",
          );
      })
      .catch((error) => {
        if (!controller.signal.aborted)
          setNotice(
            error instanceof Error
              ? error.message
              : "로그인 연결을 확인해 주세요.",
          );
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          pending.current = null;
          setBusy(false);
        }
      });
    return () => {
      mounted.current = false;
      generation.current++;
      controller.abort();
      pending.current?.abort();
    };
  }, []);
  useEffect(() => {
    const invalid = () => invalidateSession();
    window.addEventListener("driveup-auth-expired", invalid);
    return () => window.removeEventListener("driveup-auth-expired", invalid);
  }, []);
  useEffect(() => {
    if (!api) return;
    const serial = generation.current;
    const scope = api.getLocalHistoryScope?.() ?? null;
    let disposed = false;
    let request: AbortController | null = null;
    const check = async () => {
      if (
        disposed ||
        document.hidden ||
        request ||
        serial !== generation.current
      )
        return;
      const controller = new AbortController();
      request = controller;
      try {
        // Read native memory only. Never continue/login/sync here: an active guide must not restart.
        const status = parseNativeLogin(
          await nativeRequest("auth.status", {}, controller.signal),
        );
        if (
          disposed ||
          controller.signal.aborted ||
          document.hidden ||
          !mounted.current ||
          serial !== generation.current
        )
          return;
        if (!status.signedIn || (scope !== null && status.scope !== scope))
          invalidateSession();
      } catch {
        // A missing bridge or temporary transport failure does not prove logout.
      } finally {
        if (request === controller) request = null;
      }
    };
    const resume = () => {
      if (document.hidden) {
        request?.abort();
        request = null;
      } else void check();
    };
    const timer = setInterval(() => void check(), 5000);
    window.addEventListener("driveup-native-resume", resume);
    window.addEventListener("focus", resume);
    document.addEventListener("visibilitychange", resume);
    void check();
    return () => {
      disposed = true;
      clearInterval(timer);
      request?.abort();
      window.removeEventListener("driveup-native-resume", resume);
      window.removeEventListener("focus", resume);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [api]);
  async function login(provider: "kakao" | "google") {
    if (pending.current) return;
    const serial = ++generation.current;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setLoginPhase("browser");
    setNotice("");
    try {
      const status = parseNativeLogin(
        await nativeRequest("auth.begin", { provider }, controller.signal),
      );
      if (!status.signedIn)
        throw Error("로그인을 완료하지 못했어요. 다시 시도해 주세요.");
      if (!controller.signal.aborted) setLoginPhase("verify");
      await enter(status, serial, controller.signal);
    } catch (error) {
      if (!controller.signal.aborted)
        setNotice(
          error instanceof Error
            ? error.message
            : "로그인을 완료하지 못했어요.",
        );
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setBusy(false);
        setLoginPhase(null);
      }
    }
  }
  async function signOut() {
    generation.current++;
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    setApi(null);
    setBusy(true);
    setLoginPhase(null);
    try {
      const status = parseNativeLogin(
        await nativeRequest("auth.signOut", {}, controller.signal),
      );
      if (status.signedIn) throw Error("로그아웃을 확인하지 못했어요.");
      await syncNativeNavigationAccount(false, controller.signal);
      setNotice("");
    } catch {
      setNotice(
        "로그아웃과 안내 정리를 확인하지 못했어요. 다시 시도해 주세요.",
      );
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setBusy(false);
      }
    }
  }
  if (legacy)
    return (
      <DriveUpApiProvider api={nativeApi}>
        <App />
      </DriveUpApiProvider>
    );
  if (api)
    return (
      <DriveUpApiProvider key={epoch} api={api}>
        <App accountMode onSignOut={() => void signOut()} />
      </DriveUpApiProvider>
    );
  return (
    <DriveUpApiProvider api={nativeApi}>
      <Welcome
        startLabel="로그인 취소"
        onStart={loginPhase ? () => void signOut() : undefined}
        onSocialLogin={login}
        loginBusy={busy}
        loginPreparation={
          busy
            ? {
                phase: loginPhase === "browser" ? "browser" : "account",
                title:
                  loginPhase === "browser" ? "로그인 준비 중" : "계정 확인 중",
                message:
                  loginPhase === "browser"
                    ? "브라우저 로그인 후 앱으로 돌아와 주세요."
                    : "잠시만 기다려 주세요.",
              }
            : undefined
        }
        loginNotice={notice}
      />
    </DriveUpApiProvider>
  );
}

export function renderNativeAuth(root: Root, api: DriveUpApi) {
  root.render(
    <StrictMode>
      <NativeAuthRoot nativeApi={api} />
    </StrictMode>,
  );
}
