import { useRef, useState } from "react";
import { isNativeApp, nativeRequest, openNative } from "../lib/native";
import { Button, LoadingStatus, Notice, SampleTag, Spinner } from "./ui";
import { usePreferences } from "../hooks/usePreferences";
import { preferredExtraTimeText } from "../lib/format";
import Mascot from "./Mascot";

export function NativeAction({
  action,
  children,
}: {
  action: "map" | "connection" | "preferences" | "growth" | "download";
  children: React.ReactNode;
}) {
  const [error, setError] = useState("");
  const [opening, setOpening] = useState(false);
  const pending = useRef(false);
  if (!isNativeApp()) return null;
  return (
    <>
      <button
        className="native-action"
        type="button"
        data-action="secondary"
        disabled={opening}
        aria-busy={opening}
        onClick={async () => {
          if (pending.current) return;
          pending.current = true;
          setOpening(true);
          setError("");
          try {
            await openNative(action);
          } catch {
            setError("연결 기능을 열지 못했어요. 앱을 다시 실행해 주세요.");
          } finally {
            pending.current = false;
            setOpening(false);
          }
        }}
      >
        {opening && <Spinner />}
        {children}
      </button>
      {error && <p role="alert">{error}</p>}
    </>
  );
}
export function PreferencesConnection({ onBack }: { onBack: () => void }) {
  const { state, reload } = usePreferences();
  return (
    <section className="secondary-screen">
      <header>
        <button type="button" data-action="quiet" onClick={onBack}>
          ← 돌아가기
        </button>
        <SampleTag />
      </header>
      <h1 className="mt-6">내 운전 성향</h1>
      <Mascot pose="prepare" className="state-mascot" />
      {state.status === "success" ? (
        <>
          <dl className="account-list p-5">
            {[
              ["좌회전 부담", state.data.left_turn],
              ["유턴 부담", state.data.uturn],
              ["혼잡 부담", state.data.congestion],
              ["추가 허용시간", preferredExtraTimeText(state.data)],
            ].map(([label, value]) => (
              <div key={label} className="flex justify-between py-3">
                <dt>{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
          <p className="small-note">부담은 0(낮음)~4(높음) 단계예요.</p>
          <NativeAction action="preferences">성향 수정하기</NativeAction>
        </>
      ) : state.status === "error" ? (
        <Notice
          tone="error"
          title="성향을 불러오지 못했어요"
          action={<Button onClick={reload}>다시 시도</Button>}
        >
          내 정보에서 서버 연결을 확인해 주세요.
        </Notice>
      ) : (
        <LoadingStatus>연결 설정을 불러오는 중…</LoadingStatus>
      )}
    </section>
  );
}
export function ServerConnection() {
  const [status, setStatus] = useState<Record<string, unknown> | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  if (!isNativeApp()) return null;
  async function check() {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    setStatus(null);
    try {
      setStatus((await nativeRequest("status")) as Record<string, unknown>);
    } catch {
      setError(
        "서버에 연결하지 못했어요. 서버 주소와 접속 코드를 확인해 주세요.",
      );
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  return (
    <section className="connection-section">
      <h2>앱 연결</h2>
      <NativeAction action="connection">서버 연결 설정</NativeAction>
      <button
        type="button"
        className="native-action"
        data-action="secondary"
        disabled={busy}
        aria-busy={busy}
        onClick={check}
      >
        {busy && <Spinner />}
        {busy ? "확인 중…" : "서버·업데이트 확인"}
      </button>
      <NativeAction action="download">최신 APK 다운로드</NativeAction>
      {status && (
        <p role="status">
          서버 {String(status.server_version ?? "")}
          <br />
          {String(status.summary ?? "")}
        </p>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
