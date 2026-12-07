import { useRef, useState, useSyncExternalStore, type FormEvent } from "react";
import App from "../App";
import { Welcome } from "../components/AppScreens";
import { AuthenticatedAppBoundary } from "./AuthenticatedAppBoundary";
import { BrowserUserSession } from "./BrowserUserSession";
import { EmailAuthClient } from "./EmailAuthClient";
import { DriveUpApiProvider } from "../api/ApiContext";

export function EmailAuthRoot({ client }: { client: EmailAuthClient }) {
  const [emailOpen, setEmailOpen] = useState(false);
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const pendingLogin = useRef(false);
  const [notice, setNotice] = useState("");
  const state = useSyncExternalStore(
    client.session.subscribe,
    client.session.getSnapshot,
    client.session.getSnapshot,
  );
  async function login(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pendingLogin.current || state.status === "checking") return;
    pendingLogin.current = true;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const password = form.elements.namedItem("password") as HTMLInputElement;
    password.value = "";
    setBusy(true);
    setNotice("");
    try {
      await client.login(
        String(fields.get("email") || ""),
        String(fields.get("password") || ""),
      );
      setNotice("");
    } catch (error) {
      setNotice(
        error instanceof TypeError
          ? "로그인 서버에 연결하지 못했어요."
          : error instanceof Error
            ? error.message
            : "로그인을 확인하지 못했어요.",
      );
    } finally {
      fields.delete("password");
      pendingLogin.current = false;
      setBusy(false);
    }
  }
  const logout = () => {
    setEmailOpen(false);
    setEmail("");
    setNotice("");
    void client.signOut().catch((error) => setNotice(error.message));
  };
  const panel = emailOpen ? (
    <form
      onSubmit={login}
      className="space-y-3"
      aria-busy={busy}
      method="post"
      action="/auth-check"
    >
      <h2 className="text-xl font-bold">이메일로 로그인</h2>
      <label className="block text-left">
        이메일
        <input
          name="email"
          type="email"
          required
          autoComplete="username"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          disabled={busy}
          className="mt-1 w-full rounded-pill bg-mist p-3 text-ink"
        />
      </label>
      <label className="block text-left">
        비밀번호
        <input
          name="password"
          type="password"
          required
          autoComplete="current-password"
          disabled={busy}
          className="mt-1 w-full rounded-pill bg-mist p-3 text-ink"
        />
      </label>
      <button
        type="submit"
        data-action="primary"
        aria-busy={busy}
        disabled={busy || state.status === "checking"}
        className="social-login google-login"
      >
        로그인
      </button>
      {notice && <p role="status">{notice}</p>}
      <button
        type="button"
        disabled={busy}
        data-action="quiet"
        className="guest-start"
        onClick={() => {
          setEmailOpen(false);
          setEmail("");
          setNotice("");
        }}
      >
        돌아가기
      </button>
    </form>
  ) : undefined;
  return (
    <DriveUpApiProvider api={client.session.api}>
      <AuthenticatedAppBoundary
        session={client.session}
        signedOut={
          <>
            <Welcome
              onEmailLogin={() => {
                setEmailOpen(true);
                setNotice("");
              }}
              emailPanel={panel}
              loginPreparation={
                busy
                  ? { phase: "account", title: "로그인 확인 중", message: "잠시만 기다려 주세요." }
                  : undefined
              }
            />
            {!emailOpen && notice && <p role="status">{notice}</p>}
          </>
        }
      >
        <App accountMode onSignOut={logout} />
      </AuthenticatedAppBoundary>
    </DriveUpApiProvider>
  );
}

export function createEmailAuthClient(): EmailAuthClient {
  return new EmailAuthClient(new BrowserUserSession(location.origin));
}
