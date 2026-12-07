import type { ApiError } from "../api/errors";
import { publicRouteText } from "../lib/publicRouteText";

/** 오류 종류별 안내 문구. 서버 원문 메시지 형식은 미확정이라 그대로 노출하지 않는다. */
export function errorMessage(error: ApiError): string {
  switch (error.kind) {
    case "network":
      if (
        error.message.startsWith("REPLAY ") ||
        error.message.startsWith("저장 경로 ")
      )
        return publicRouteText(error.message);
      return "연결 상태를 확인한 뒤 다시 시도해 주세요.";
    case "http":
      if (
        error.message.startsWith("REPLAY ") ||
        error.message.startsWith("저장 경로 ")
      )
        return publicRouteText(error.message);
      return `서버가 요청을 처리하지 못했어요${error.status ? ` (HTTP ${error.status})` : ""}. 잠시 후 다시 시도해 주세요.`;
    case "contract":
      return "서비스 응답을 불러오지 못했어요. 잠시 후 다시 시도해 주세요.";
    case "not_configured":
      return "서비스에 연결할 수 없어요. 잠시 후 다시 시도해 주세요.";
  }
}
