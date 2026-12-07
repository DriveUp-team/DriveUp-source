// 구현 선택 지점. 화면은 이 파일이 만든 DriveUpApi 만 사용한다.
// 개발 서버에서만 VITE_DRIVEUP_API_MODE=mock을 사용할 수 있다.
//   VITE_DRIVEUP_API_MODE=http            → 기존 DriveUp 서버 (VITE_DRIVEUP_API_BASE_URL 필요)
// 서버 모드에서 접근 정보가 없으면 '서버 미설정' 상태로 실행하며, 예시 모드로 몰래 바꾸지 않는다.
import {
  createHttpDriveUpApi,
  createUnconfiguredDriveUpApi,
} from "./http/httpDriveUpApi";
import { createMockDriveUpApi } from "./mock/mockDriveUpApi";
import { isNativeApp } from "../lib/native";
import { createNativeApi } from "./nativeDriveUpApi";
import type { DriveUpApi } from "./types";

export function createDriveUpApiFromEnv(
  env: ImportMetaEnv = import.meta.env,
): DriveUpApi {
  if (isNativeApp()) return createNativeApi();
  const mode = env.VITE_DRIVEUP_API_MODE?.trim() || (env.DEV ? "mock" : "http");
  if (env.DEV && mode === "mock") return createMockDriveUpApi();
  if (mode === "http") {
    const baseUrl = env.VITE_DRIVEUP_API_BASE_URL?.trim();
    if (!baseUrl)
      return createUnconfiguredDriveUpApi(
        "서비스에 연결할 수 없어요. 잠시 후 다시 시도해 주세요.",
      );
    return createHttpDriveUpApi({ baseUrl });
  }
  return createUnconfiguredDriveUpApi(
    "서비스에 연결할 수 없어요. 잠시 후 다시 시도해 주세요.",
  );
}

export type { DriveUpApi, ApiSource, RequestOptions } from "./types";
export { ApiError, isAbortError } from "./errors";
