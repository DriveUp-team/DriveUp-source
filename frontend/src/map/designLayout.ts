// 디자인용 지도 전용 그림 좌표. 실제 위도·경도나 실제 경로 데이터가 아니다.
// SVG 좌표계(760×600)에서의 위치이며 DesignMap 에서만 사용한다.
import type { Place } from "../types/driveUp";

export type Pt = { x: number; y: number };

export const WORLD = { width: 760, height: 600 };

/** 예시 장소별 그림 위치 (보기 좋게 배치한 값) */
const designPoints: Record<string, Pt> = {
  p1: { x: 160, y: 170 },
  p2: { x: 120, y: 430 },
  p3: { x: 150, y: 250 },
  p4: { x: 520, y: 460 },
  p5: { x: 640, y: 380 },
  p6: { x: 600, y: 110 },
  p7: { x: 670, y: 540 },
  p8: { x: 390, y: 250 },
  p9: { x: 300, y: 400 },
  here: { x: 230, y: 130 },
};

/** 표에 없는 장소(서버 검색 결과 등)는 위도·경도를 서울 근처 범위로 단순 투영해 그림 위치만 정한다. */
export function designPointOf(place: Place): Pt {
  const known = designPoints[place.id];
  if (known) return known;
  const clamp = (v: number, a: number, b: number) =>
    Math.min(b, Math.max(a, v));
  return {
    x: clamp(40 + ((place.longitude - 126.85) / 0.3) * 680, 40, 720),
    y: clamp(60 + ((37.62 - place.latitude) / 0.2) * 500, 60, 560),
  };
}

/** 후보 순서(index)에 따라 출발→도착을 잇는 그림용 경로. 시작·끝은 항상 표식 위치와 같다. */
export function designRoutePoints(o: Pt, d: Pt, index: number): Pt[] {
  if (index >= 2) {
    const offset = 45 + (index - 2) * 22;
    const y = Math.min(o.y, d.y) - offset;
    return [o, { x: o.x, y }, { x: d.x, y }, d];
  }
  if (index === 0) {
    const mx = o.x + (d.x - o.x) * 0.55;
    return [o, { x: mx, y: o.y }, { x: mx, y: d.y }, d];
  }
  const my = o.y + (d.y - o.y) * 0.6;
  // 두 장소가 거의 같은 세로줄이면 겹치지 않게 옆으로 돌아간다
  const detour = Math.abs(d.x - o.x) < 40 ? 70 : 0;
  return [
    o,
    { x: o.x - detour, y: o.y },
    { x: o.x - detour, y: my },
    { x: d.x, y: my },
    d,
  ].filter((p, i, a) => i === 0 || p.x !== a[i - 1].x || p.y !== a[i - 1].y);
}

export const toPathD = (pts: Pt[]) =>
  pts.map((p, i) => `${i ? "L" : "M"}${p.x} ${p.y}`).join(" ");
