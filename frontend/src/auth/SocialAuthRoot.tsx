import { useEffect, useState, useSyncExternalStore } from "react";
import App from "../App";
import { DriveUpApiProvider } from "../api/ApiContext";
import type { DriveUpApi } from "../api/types";
import { Welcome } from "../components/AppScreens";
import { AuthenticatedAppBoundary } from "./AuthenticatedAppBoundary";
import { SocialAuthClient, type SocialProvider } from "./SocialAuthClient";

export function SocialAuthRoot({
  client,
  callback,
  guestApi,
}: {
  client: SocialAuthClient;
  callback: Promise<string>;
  guestApi: DriveUpApi;
}) {
  const [busy, setBusy] = useState(true);
  const [notice, setNotice] = useState("");
  // Bootstrap callback is a shared one-shot promise even in StrictMode.
  const [settled] = useState(() => callback);
  const state = useSyncExternalStore(
    client.session.subscribe,
    client.session.getSnapshot,
    client.session.getSnapshot,
  );
  // Subscribe to completion with an effect; cleanup prevents old mounts updating state.
  useCallbackNotice(settled, setBusy, setNotice);
  async function login(provider: SocialProvider) {
    if (busy) return;
    setBusy(true);
    setNotice("로그인 화면으로 이동하고 있어요.");
    try {
      const url = await client.start(provider);
      if (url) location.assign(url);
    } catch (error) {
      setNotice(
        error instanceof TypeError
          ? "로그인 서버 연결을 확인해 주세요."
          : error instanceof Error
            ? error.message
            : "로그인을 확인하지 못했어요.",
      );
    } finally {
      setBusy(false);
    }
  }
  if (state.status === "ready")
    return (
      <AuthenticatedAppBoundary session={client.session} signedOut={null}>
        <App
          accountMode
          onSignOut={() => {
            setNotice("");
            void client.signOut().catch((error) => setNotice(error.message));
          }}
        />
      </AuthenticatedAppBoundary>
    );
  return (
    <DriveUpApiProvider api={guestApi}>
      <Welcome
        onSocialLogin={login}
        loginBusy={busy || state.status === "checking"}
        loginNotice={notice}
      />
    </DriveUpApiProvider>
  );
}

function useCallbackNotice(
  callback: Promise<string>,
  setBusy: (value: boolean) => void,
  setNotice: (value: string) => void,
) {
  useEffect(() => {
    let active = true;
    void callback.then((message) => {
      if (active) {
        setBusy(false);
        setNotice(message);
      }
    });
    return () => {
      active = false;
    };
  }, [callback, setBusy, setNotice]);
}
