// Vite development fixture only; never used by main.tsx or production build.
import ReactDOM from "react-dom/client";
import App from "../src/App";
import { BrowserUserSession } from "../src/auth/BrowserUserSession";
import { AuthenticatedAppBoundary } from "../src/auth/AuthenticatedAppBoundary";
import "../src/index.css";
const session = new BrowserUserSession(location.origin);
ReactDOM.createRoot(document.getElementById("root")!).render(
  <>
    <nav aria-label="합성 계정 QA">
      <button
        onClick={() => {
          void session.acceptToken("test.a.token");
        }}
      >
        QA 계정 A
      </button>
      <button
        onClick={() => {
          void session.acceptToken("test.b.token");
        }}
      >
        QA 계정 B
      </button>
      <button onClick={session.signOut}>QA 로그아웃</button>
    </nav>
    <AuthenticatedAppBoundary session={session} signedOut={<p>QA 로그인 전</p>}>
      <App />
    </AuthenticatedAppBoundary>
  </>,
);
