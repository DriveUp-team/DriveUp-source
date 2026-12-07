import type { Root } from "react-dom/client";
import Mascot from "../components/Mascot";
import { Button } from "../components/ui";
import { consumeNativeOAuthRelay } from "./nativeOAuthRelayTarget";
import "./native-oauth-relay.css";

/** Development callback sends only a short-lived code; the verifier remains in Android. */
export function renderNativeOAuthRelay(root: Root): boolean {
  const target = consumeNativeOAuthRelay(location.href, sessionStorage);
  if (target === null) return false;
  history.replaceState(null, "", "/auth/callback");
  const meta = document.createElement("meta");
  meta.name = "referrer";
  meta.content = "no-referrer";
  document.head.append(meta);
  const confirmed = target.includes("?code=");
  root.render(
    <main
      className="app-shell oauth-return"
      aria-labelledby="oauth-return-title"
    >
      <div className="oauth-return-card">
        <div className="oauth-return-art" aria-hidden="true">
          <Mascot pose={confirmed ? "celebrate" : "retry"} />
        </div>
        <p className="oauth-return-label">DriveUp 로그인</p>
        <h1 id="oauth-return-title">
          {confirmed ? "로그인 확인을 마쳤어요" : "로그인을 완료하지 못했어요"}
        </h1>
        <p className="oauth-return-description">
          {confirmed
            ? "앱으로 돌아가 연결을 완료해 주세요."
            : "로그인이 취소되었거나 만료됐어요. 앱에서 다시 시도해 주세요."}
        </p>
        <Button type="button" onClick={() => location.assign(target)}>
          DriveUp으로 돌아가기
        </Button>
      </div>
    </main>,
  );
  return true;
}
