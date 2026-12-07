// API 오류 분류. 화면은 kind 로만 안내 문구를 고른다.
export type ApiErrorKind =
  | "network" // 연결 실패
  | "http" // 서버가 오류 상태 코드를 반환
  | "contract" // 응답 형식을 해석할 수 없음 (전체 명세 대조 필요)
  | "not_configured"; // 서버 접근 정보가 설정되지 않음

export class ApiError extends Error {
  readonly kind: ApiErrorKind;
  readonly status?: number;
  readonly cause?: unknown;

  constructor(
    kind: ApiErrorKind,
    message: string,
    options?: { status?: number; cause?: unknown },
  ) {
    super(message);
    this.cause = options?.cause;
    this.name = "ApiError";
    this.kind = kind;
    this.status = options?.status;
  }
}

/** 사용자가 취소했거나 더 최신 요청으로 대체된 요청. 연결 오류로 표시하지 않는다. */
export function isAbortError(error: unknown): boolean {
  return error instanceof DOMException
    ? error.name === "AbortError"
    : (error as { name?: string } | null)?.name === "AbortError";
}

export function toApiError(error: unknown): ApiError {
  if (error instanceof ApiError) return error;
  return new ApiError(
    "network",
    error instanceof Error ? error.message : "알 수 없는 오류",
    { cause: error },
  );
}

export function abortError(): DOMException {
  return new DOMException("요청이 취소되었어요.", "AbortError");
}
