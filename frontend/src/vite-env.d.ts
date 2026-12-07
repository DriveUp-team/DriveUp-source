/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Opt-in browser social auth. Native/guest API selection is unchanged. */
  readonly VITE_DRIVEUP_SOCIAL_AUTH?: string;
  /** Public browser SDK key only; domain-restricted. Never use REST/Native keys. */
  readonly VITE_KAKAO_JAVASCRIPT_KEY?: string;
  /** 'mock'(기본값) | 'http' */
  readonly VITE_DRIVEUP_API_MODE?: string;
  /** 기존 DriveUp 서버 주소. 공개되어도 되는 주소만 넣는다. 비밀키·토큰 금지. */
  readonly VITE_DRIVEUP_API_BASE_URL?: string;
  /** Local development replay controls only; never an API key. */
  readonly VITE_DRIVEUP_REPLAY?: string;
  readonly VITE_DRIVEUP_SAVED_PREVIEW?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
