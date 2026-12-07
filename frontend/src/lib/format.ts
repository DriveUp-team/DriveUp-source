// 화면 표시용 단위 변환. 데이터는 초·미터로 유지하고 표시할 때만 분·km 로 바꾼다.
// 값이 없으면 null 을 돌려주며, 화면에서 '정보 없음'으로 표시한다(0 으로 바꾸지 않음).
import type { CongestionLevel, Preferences } from "../types/driveUp";

export function shortPlaceName(name: string): string {
  const characters = Array.from(name.normalize());
  return characters.length > 6 ? characters.slice(0, 6).join("") + "..." : name;
}

export const NO_INFO = "정보 없음";

export function toMinutes(sec: number | null): number | null {
  return sec === null ? null : Math.max(1, Math.round(sec / 60));
}

export function toKmText(m: number | null): string | null {
  if (m === null) return null;
  const km = m / 1000;
  return `${km >= 100 ? Math.round(km) : Number(km.toFixed(1))}km`;
}

export function minutesText(sec: number | null): string {
  const min = toMinutes(sec);
  if (min === null) return NO_INFO;
  return min >= 60 ? `${Math.floor(min / 60)}시간 ${min % 60}분` : `${min}분`;
}

export function additionalTimeText(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  if (remainder === 0) return `${minutes}분`;
  return minutes > 0 ? `${minutes}분 ${remainder}초` : `${remainder}초`;
}

export const countText = (n: number | null, unit = "회") =>
  n === null ? NO_INFO : `${n}${unit}`;
export const congestionText = (c: CongestionLevel | null) =>
  typeof c === "number" ? `${Number(c.toFixed(2))}/1` : (c ?? NO_INFO);
export const distanceText = (m: number | null) => toKmText(m) ?? NO_INFO;
export const tollText = (won: number | null | undefined) =>
  won != null && Number.isSafeInteger(won) && won >= 0
    ? `${won.toLocaleString("ko-KR")}원`
    : NO_INFO;

export function preferredExtraTimeText(prefs: Preferences): string {
  const perDistance = prefs.max_extra_minutes_per_100km;
  return perDistance == null
    ? `${prefs.max_extra_minutes}분`
    : `100km당 ${perDistance}분`;
}
