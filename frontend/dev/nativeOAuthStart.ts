/** Render the loopback handoff after the authorization URL has been validated. */
export function renderNativeOAuthStart(authorize: string) {
  const destination = JSON.stringify(authorize).replace(/</g, "\\u003c");
  return `<!doctype html>
<html lang="ko">
<head>
  <meta charset="utf-8">
  <meta name="referrer" content="no-referrer">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>DriveUp 로그인</title>
  <link rel="stylesheet" href="/src/index.css?direct">
  <link rel="stylesheet" href="/src/modern-theme.css?direct">
  <link rel="stylesheet" href="/src/auth/native-oauth-relay.css?direct">
</head>
<body>
  <main class="app-shell oauth-return" aria-labelledby="oauth-return-title">
    <div class="oauth-return-card">
      <div class="oauth-return-art" aria-hidden="true">
        <img class="context-mascot" src="/src/assets/mascots/prepare.png" alt="" width="128" height="128">
      </div>
      <p class="oauth-return-label">DriveUp 로그인</p>
      <h1 id="oauth-return-title">로그인 화면으로 이동하고 있어요</h1>
      <p class="oauth-return-description" id="login-status" role="status">화면이 넘어가지 않으면 아래 버튼을 눌러 주세요.</p>
      <button class="primary-action action-label" data-action="primary" id="continue-login" type="button" hidden>로그인 계속하기</button>
      <noscript><p class="oauth-return-description">브라우저에서 JavaScript를 허용한 뒤 앱에서 다시 로그인해 주세요.</p></noscript>
    </div>
  </main>
  <!-- Continue login without waiting for styles or the font CDN. -->
  <script type="module" async>
    const status = document.getElementById("login-status");
    const button = document.getElementById("continue-login");
    function continueLogin() {
      try {
        sessionStorage.setItem("driveup.native.oauth.v1", String(Date.now()));
        location.replace(${destination});
      } catch {
        status.textContent = "로그인을 이어갈 수 없어요. 다시 시도하거나 브라우저 설정에서 사이트 데이터 저장을 허용해 주세요.";
      }
    }
    button.hidden = false;
    button.addEventListener("click", continueLogin);
    try {
      history.replaceState(null, "", "/auth/native-start");
    } catch {
      // Continue in the same tab even if browser history cannot be changed.
    }
    continueLogin();
  </script>
</body>
</html>`;
}
