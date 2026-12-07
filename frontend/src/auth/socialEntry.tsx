import { StrictMode } from "react";
import type { Root } from "react-dom/client";
import type { DriveUpApi } from "../api/types";
import { BrowserUserSession } from "./BrowserUserSession";
import { SocialAuthClient } from "./SocialAuthClient";
import { SocialAuthRoot } from "./SocialAuthRoot";
import { renderNativeOAuthRelay } from "./NativeOAuthRelay";

export function renderSocialAuth(root: Root, guestApi: DriveUpApi) {
  if (renderNativeOAuthRelay(root)) return;
  const client = new SocialAuthClient(
    new BrowserUserSession(location.origin + "/account"),
  );
  // Consume callback exactly once before rendering; never persist callback/token.
  const callback = client
    .finishCallback(location.href, () => history.replaceState(null, "", "/"))
    .then(
      () => "",
      () => "로그인을 완료하지 못했어요. 같은 창에서 다시 시도해 주세요.",
    );
  root.render(
    <StrictMode>
      <SocialAuthRoot client={client} callback={callback} guestApi={guestApi} />
    </StrictMode>,
  );
}
