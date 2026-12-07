import type { Place } from "../types/driveUp";
import { nativeRequest } from "./native";

export type NativeLocationSettings = "device" | "app";
export class NativeLocationError extends Error {
  constructor(
    message: string,
    public readonly recovery?: NativeLocationSettings,
  ) {
    super(message);
    this.name = "NativeLocationError";
  }
}
type LocationStatus = {
  supported: boolean;
  precise_permission: boolean;
  gps_enabled: boolean;
  permission_state: "PRECISE" | "APPROXIMATE" | "DENIED";
  cleanup_pending: boolean;
};
function locationStatus(value: unknown, requestId?: string): LocationStatus {
  if (!value || typeof value !== "object")
    throw new NativeLocationError("기기의 위치 설정 상태를 확인하지 못했어요.");
  const v = value as Record<string, unknown>;
  if (
    typeof v.supported !== "boolean" ||
    typeof v.precise_permission !== "boolean" ||
    typeof v.gps_enabled !== "boolean" ||
    typeof v.cleanup_pending !== "boolean" ||
    typeof v.permission_state !== "string" ||
    !["PRECISE", "APPROXIMATE", "DENIED"].includes(v.permission_state) ||
    (v.permission_state === "PRECISE") !== v.precise_permission ||
    (requestId !== undefined && v.request_id !== requestId)
  )
    throw new NativeLocationError("기기의 위치 설정 상태를 확인하지 못했어요.");
  return v as LocationStatus;
}
function requireGps(status: LocationStatus) {
  if (!status.gps_enabled)
    throw new NativeLocationError(
      "기기의 GPS 위치 사용이 꺼져 있어요. 위치 설정에서 켠 뒤 현재 위치를 다시 확인해 주세요.",
      "device",
    );
}
function permissionError(status: LocationStatus): NativeLocationError {
  return new NativeLocationError(
    status.permission_state === "APPROXIMATE"
      ? "대략적인 위치만 허용되어 있어요. 앱 권한에서 정확한 위치를 허용한 뒤 다시 시도해 주세요."
      : "위치 권한이 허용되지 않았어요. 앱 권한을 확인한 뒤 다시 시도해 주세요.",
    "app",
  );
}

/** Opens this device's settings; never changes permissions or starts collection on return. */
export async function openNativeLocationSettings(
  target: NativeLocationSettings,
  signal: AbortSignal,
): Promise<void> {
  if (target !== "device" && target !== "app")
    throw Error("위치 설정 대상을 확인하지 못했어요.");
  const result = await nativeRequest("location.settings", { target }, signal);
  if (
    !result ||
    typeof result !== "object" ||
    !("opened" in result) ||
    result.opened !== true
  )
    throw Error(
      "위치 설정 화면을 열지 못했어요. 기기 설정에서 직접 확인해 주세요.",
    );
}

/** Explicit one-shot origin selection, separate from navigation's private GPS stream. */
export async function getNativeOrigin(
  signal: AbortSignal,
  confirmPermission?: () => Promise<boolean>,
  onAcquiring?: () => void,
): Promise<Place> {
  const requestId = crypto.randomUUID();
  let nativePending = false;
  const cancelled = () => {
    if (!nativePending) return;
    nativePending = false;
    void nativeRequest("location.cancel", { request_id: requestId }).catch(
      () => {},
    );
  };
  signal.addEventListener("abort", cancelled, { once: true });
  try {
    if (signal.aborted || document.hidden)
      throw new DOMException("위치 요청을 취소했어요.", "AbortError");
    nativePending = true;
    const status = locationStatus(
      await nativeRequest("location.begin", { request_id: requestId }, signal),
      requestId,
    );
    if (!status.supported)
      throw Error("이 앱에서 현재 위치를 불러올 수 없어요.");
    requireGps(status);
    if (!status.precise_permission) {
      const allowed = await confirmPermission?.();
      if (allowed === false || signal.aborted || document.hidden)
        throw new DOMException("위치 요청을 취소했어요.", "AbortError");
      const updated = locationStatus(
        await nativeRequest(
          "location.permission",
          { request_id: requestId },
          signal,
        ),
        requestId,
      );
      if (!updated.supported)
        throw new NativeLocationError(
          "이 앱에서는 기기 위치를 사용할 수 없어요.",
        );
      requireGps(updated);
      if (!updated.precise_permission) throw permissionError(updated);
    }
    if (signal.aborted || document.hidden)
      throw new DOMException("위치 요청을 취소했어요.", "AbortError");
    onAcquiring?.();
    let value: unknown;
    try {
      value = await nativeRequest(
        "location.current",
        { request_id: requestId },
        signal,
      );
    } catch (error) {
      if (signal.aborted || document.hidden) throw error;
      let latest: LocationStatus;
      try {
        latest = locationStatus(
          await nativeRequest("location.status", {}, signal),
        );
      } catch {
        throw error;
      }
      if (!latest.supported)
        throw new NativeLocationError(
          "이 앱에서는 기기 위치를 사용할 수 없어요.",
        );
      if (latest.cleanup_pending)
        throw new NativeLocationError(
          "위치 수신을 끝내지 못했어요. 잠시 후 다시 시도해 주세요.",
        );
      requireGps(latest);
      if (!latest.precise_permission) throw permissionError(latest);
      throw new NativeLocationError(
        "정확한 현재 위치를 받지 못했어요. 잠시 후 다시 시도해 주세요.",
      );
    }
    if (signal.aborted || document.hidden)
      throw new DOMException("위치 요청을 취소했어요.", "AbortError");
    if (!value || typeof value !== "object")
      throw Error("기기의 위치 응답을 확인하지 못했어요.");
    const result = value as Record<string, unknown>;
    const { latitude, longitude, accuracy_m: accuracy, age_ms: age } = result;
    const captured = result.captured_at_ms;
    const receiptAge =
      typeof captured === "number" ? Date.now() - captured : NaN;
    if (
      result.request_id !== requestId ||
      result.source !== "LIVE" ||
      result.mocked !== false ||
      typeof latitude !== "number" ||
      !Number.isFinite(latitude) ||
      latitude < -90 ||
      latitude > 90 ||
      typeof longitude !== "number" ||
      !Number.isFinite(longitude) ||
      longitude < -180 ||
      longitude > 180 ||
      typeof accuracy !== "number" ||
      !Number.isFinite(accuracy) ||
      accuracy < 0 ||
      accuracy > 30 ||
      typeof age !== "number" ||
      !Number.isFinite(age) ||
      age < 0 ||
      age > 5000 ||
      typeof captured !== "number" ||
      !Number.isSafeInteger(captured) ||
      captured <= 0 ||
      !Number.isFinite(receiptAge) ||
      receiptAge < 0 ||
      receiptAge > 5000
    )
      throw Error("정확한 현재 위치를 확인하지 못했어요. 다시 시도해 주세요.");
    return {
      id: "android-current-location-" + requestId,
      name: "현재 위치",
      address: `기기 위치 · 오차 약 ${Math.ceil(accuracy)}m`,
      latitude,
      longitude,
      ...(typeof result.heading_deg === "number" && Number.isFinite(result.heading_deg) &&
        result.heading_deg >= 0 && result.heading_deg < 360
        ? { deviceHeading: result.heading_deg }
        : {}),
    };
  } finally {
    signal.removeEventListener("abort", cancelled);
    cancelled();
  }
}
