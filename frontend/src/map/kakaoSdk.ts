/** Minimal structural types for the official SDK; no provider HTTP client. */
export interface Coordinate {
  getLat(): number;
  getLng(): number;
}
export interface Bounds {
  extend(point: Coordinate): void;
  isEmpty(): boolean;
}
export interface KakaoMap {
  setCenter(position: Coordinate): void;
  setBounds(
    bounds: Bounds,
    top?: number,
    right?: number,
    bottom?: number,
    left?: number,
  ): void;
  setLevel(level: number): void;
  getLevel(): number;
  relayout(): void;
  addOverlayMapTypeId?(id: number): void;
  removeOverlayMapTypeId?(id: number): void;
}
export interface Overlay {
  setMap(map: KakaoMap | null): void;
  setPosition?(position: Coordinate): void;
}
export interface KakaoMaps {
  load(callback: () => void): void;
  MapTypeId?: Record<string, number>;
  Tileset?: {
    new (options: { width: number; height: number; getTile: () => HTMLElement }): object;
    add(key: string, tileset: object): void;
  };
  LatLng: new (latitude: number, longitude: number) => Coordinate;
  LatLngBounds: new () => Bounds;
  Map: new (
    container: HTMLElement,
    options: { center: Coordinate; level: number },
  ) => KakaoMap;
  Marker: new (options: {
    map: KakaoMap;
    position: Coordinate;
    title: string;
  }) => Overlay;
  CustomOverlay?: new (options: {
    map: KakaoMap;
    position: Coordinate;
    content: HTMLElement | SVGElement;
    zIndex: number;
    yAnchor: number;
  }) => Overlay;
  Polyline: new (options: {
    map: KakaoMap;
    path: Coordinate[];
    strokeWeight: number;
    strokeColor: string;
    strokeOpacity: number;
    strokeStyle: string;
    zIndex: number;
  }) => Overlay;
  event: {
    addListener(target: object, type: string, callback: () => void): void;
    removeListener(target: object, type: string, callback: () => void): void;
  };
}
declare global {
  interface Window {
    kakao?: { maps: KakaoMaps };
  }
}
let loading: Promise<KakaoMaps> | undefined;

export function loadKakaoMaps(): Promise<KakaoMaps> {
  const key = import.meta.env.VITE_KAKAO_JAVASCRIPT_KEY?.trim();
  if (!key)
    return Promise.reject(
      new Error(
        "웹 지도 JavaScript 키 설정이 필요해요. REST 키는 사용하지 않습니다.",
      ),
    );
  if (loading) return loading;
  loading = new Promise((resolve, reject) => {
    let settled = false;
    const script = document.createElement("script");
    const fail = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      script.onload = script.onerror = null;
      script.remove();
      reject(
        new Error(
          "카카오 지도를 불러오지 못했어요. JavaScript 키·등록 도메인·지도 사용 설정과 네트워크를 확인해 주세요.",
        ),
      );
    };
    const timeout = window.setTimeout(fail, 15000);
    script.async = true;
    script.src = `https://dapi.kakao.com/v2/maps/sdk.js?autoload=false&appkey=${encodeURIComponent(key)}`;
    script.onerror = fail;
    script.onload = () => {
      try {
        if (!window.kakao?.maps) return fail();
        window.kakao.maps.load(() => {
          if (settled) return;
          settled = true;
          clearTimeout(timeout);
          script.onload = script.onerror = null;
          resolve(window.kakao!.maps);
        });
      } catch {
        fail();
      }
    };
    document.head.append(script);
  });
  return loading;
}
