import { distanceText } from "../lib/format";
import { maneuverAction } from "./lanePreparation";

type Maneuver = { text: string; type?: number; distance_m: number; destination_distance_m?: number | null };

const symbols = {
  straight: "M18 32V5M9 14l9-9 9 9",
  left: "M27 32V21a8 8 0 0 0-8-8H6m8-8-8 8 8 8",
  right: "M9 32V21a8 8 0 0 1 8-8h13m-8-8 8 8-8 8",
  uturn: "M28 32V15a8 8 0 0 0-16 0v11m-6-6 6 6 6-6",
  bearLeft: "M24 32V22L8 6m0 12V6h12",
  bearRight: "M12 32V22L28 6m-12 0h12v12",
  roundabout: "M17 33v-7a9 9 0 1 0-7-4M8 16l1 7 7-2",
  toll: "M4 13h28L28 7H8zM8 14v15m20-15v15M14 29v-9m8 9v-9",
  flag: "M8 32V6m0 1c7-5 13 5 21 0v13c-8 5-14-5-21 0",
  waypoint: "M18 32s10-10 10-18a10 10 0 1 0-20 0c0 8 10 18 10 18zm3-18a3 3 0 1 1-6 0 3 3 0 0 1 6 0",
} as const;

// Kakao Mobility guide types describe the immediate maneuver even when its text mentions a later turn.
const guideIcons: Partial<Record<number, keyof typeof symbols>> = {
  0: "straight", 1: "left", 2: "right", 3: "uturn", 29: "straight", 101: "flag",
  5: "bearLeft", 8: "bearLeft", 11: "bearLeft", 43: "bearLeft", 46: "bearLeft", 48: "bearLeft", 82: "bearLeft",
  6: "bearRight", 9: "bearRight", 12: "bearRight", 44: "bearRight", 47: "bearRight", 49: "bearRight", 83: "bearRight",
  84: "toll", 85: "toll", 300: "toll",
};

function symbolFor(text: string, type?: number): keyof typeof symbols {
  if (type !== undefined) {
    const icon = guideIcons[type];
    if (icon) return icon;
    if ((type >= 30 && type <= 41) || (type >= 70 && type <= 81)) return "roundabout";
  }
  if (/^(도착지|목적지)(\s|$)/.test(text)) return "flag";
  if (/톨게이트|요금소|원톨링/.test(text)) return "toll";
  if (/회전\s*교차로|로터리/.test(text)) return "roundabout";
  if (/유턴|U턴/i.test(text)) return "uturn";
  if (/좌회전/.test(text)) return "left";
  if (/우회전/.test(text)) return "right";
  if (/왼쪽|좌측/.test(text)) return "bearLeft";
  if (/오른쪽|우측/.test(text)) return "bearRight";
  if (/직진|12시\s*방향/.test(text)) return "straight";
  return "waypoint";
}

export default function ManeuverBanner({ guide }: { guide: Maneuver }) {
  const symbol = symbolFor(guide.text, guide.type);
  const parts = guide.text.trim().match(/^(.+?\s방면)(?:으로)?\s+(.+)$/);
  const action = maneuverAction(parts?.[2] ?? guide.text, guide.type)
    .replace(/^(오른쪽|왼쪽)에 (고속\s*도로 (?:입구|출구))$/, "$1 $2");
  const goalDistance = symbol === "flag" && guide.distance_m <= 150 ? guide.destination_distance_m : null;
  const distance = goalDistance ?? guide.distance_m;
  const distanceLabel = distance < 1000 ? `${goalDistance != null ? Math.ceil(distance) : Math.round(distance)}m` : distanceText(distance);
  return <>
    <span className="versioned-status-icon" aria-hidden="true" data-maneuver={symbol}>
      <svg width="36" height="36" viewBox="0 0 36 38" fill="none" stroke="currentColor"
        strokeWidth="3.1" strokeLinecap="round" strokeLinejoin="round"><path d={symbols[symbol]} /></svg>
    </span>
    <div className="versioned-next">
      <div className="guidance-distance-row">
        <strong className="versioned-turn-distance">{distanceLabel}</strong>
        <span>{goalDistance != null ? "직선거리" : symbol === "flag" ? "경로 끝까지" : "앞"}</span>
      </div>
      <div role="status">
        <h2>{action}</h2>
        {parts && <p className="maneuver-direction">{parts[1]}</p>}
      </div>
    </div>
  </>;
}
