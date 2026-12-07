import type { Place } from "../types/driveUp";

function placeFromPosition(position: GeolocationPosition): Place {
  const { latitude, longitude, accuracy } = position.coords;
  if (
    !Number.isFinite(latitude) ||
    latitude < -90 ||
    latitude > 90 ||
    !Number.isFinite(longitude) ||
    longitude < -180 ||
    longitude > 180
  ) {
    throw new Error(
      "기기의 위치 좌표를 확인하지 못했어요. 다시 시도해 주세요.",
    );
  }
  if (!Number.isFinite(accuracy) || accuracy < 0) {
    throw new Error(
      "정확한 위치를 확인하지 못했어요. 기기의 위치 설정을 확인하고 다시 시도해 주세요.",
    );
  }
  if (accuracy > 200) {
    throw new Error(
      `기기가 보고한 위치 오차가 약 ${Math.ceil(accuracy).toLocaleString("ko-KR")}m예요. 기기의 정확한 위치 설정을 확인하고 다시 시도해 주세요.`,
    );
  }
  const age = Date.now() - position.timestamp;
  if (!Number.isFinite(age) || age < -5000) {
    throw new Error(
      "기기 위치의 시각을 확인할 수 없어요. 기기의 날짜·시간 설정을 확인하고 다시 시도해 주세요.",
    );
  }
  if (age > 30000) {
    throw new Error(
      `약 ${Math.ceil(age / 1000)}초 전 위치여서 출발지로 사용하지 않았어요. 현재 위치를 다시 확인해 주세요.`,
    );
  }
  return {
    id: "browser-current-location-" + crypto.randomUUID(),
    name: "현재 위치",
    address: `기기 위치 · 오차 약 ${Math.ceil(accuracy)}m`,
    latitude,
    longitude,
    ...(position.coords.heading !== null &&
    Number.isFinite(position.coords.heading) &&
    position.coords.heading >= 0 &&
    position.coords.heading < 360
      ? { deviceHeading: position.coords.heading }
      : {}),
  };
}

export function watchBrowserOrigin(
  update: (place: Place | null) => void,
): () => void {
  let active = true;
  if (!navigator.geolocation?.watchPosition) return () => {};
  const watch = navigator.geolocation.watchPosition(
    (position) => {
      if (!active) return;
      try {
        update(placeFromPosition(position));
      } catch {
        update(null);
      }
    },
    () => {
      if (active) update(null);
    },
    { enableHighAccuracy: true, maximumAge: 10000, timeout: 15000 },
  );
  return () => {
    active = false;
    navigator.geolocation.clearWatch(watch);
  };
}

/** One device position for the origin. No watch, persistence, logging or provider call. */
export function getBrowserOrigin(signal: AbortSignal): Promise<Place> {
  return requestBrowserPosition(signal, 0);
}

// When Home is already tracking, a recent GPS fix also works while the device is stationary.
export function getHomeBrowserOrigin(signal: AbortSignal): Promise<Place> {
  return requestBrowserPosition(signal, 5000);
}

function requestBrowserPosition(
  signal: AbortSignal,
  maximumAge: number,
): Promise<Place> {
  return new Promise((resolve, reject) => {
    if (!window.isSecureContext || !navigator.geolocation) {
      reject(
        new Error(
          "이 브라우저에서 위치를 사용할 수 없어요. 앱이나 HTTPS로 접속해 다시 시도해 주세요.",
        ),
      );
      return;
    }
    let settled = false;
    const finish = (work: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      work();
    };
    const abort = () =>
      finish(() =>
        reject(new DOMException("위치 요청을 취소했습니다.", "AbortError")),
      );
    const timer = window.setTimeout(
      () =>
        finish(() =>
          reject(
            new Error(
              "위치 확인 시간이 초과됐어요. 기기의 위치 설정을 확인하고 다시 시도해 주세요.",
            ),
          ),
        ),
      20000,
    );
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) return abort();
    try {
      navigator.geolocation.getCurrentPosition(
        (position) =>
          finish(() => {
            try {
              resolve(placeFromPosition(position));
            } catch (error) {
              reject(error);
            }
          }),
        (error) =>
          finish(() =>
            reject(
              new Error(
                error.code === 1
                  ? "위치 권한이 허용되지 않았어요. 브라우저와 기기의 위치 설정을 확인하고 다시 시도해 주세요."
                  : error.code === 3
                    ? "위치 확인 시간이 초과됐어요. 잠시 후 다시 시도해 주세요."
                    : "기기 위치를 받지 못했어요. 기기의 위치 설정을 확인하고 다시 시도해 주세요.",
              ),
            ),
          ),
        { enableHighAccuracy: true, maximumAge, timeout: 15000 },
      );
    } catch {
      finish(() =>
        reject(
          new Error(
            "위치 요청을 시작하지 못했어요. 잠시 후 다시 시도해 주세요.",
          ),
        ),
      );
    }
  });
}
