import type { CSSProperties } from "react";
import sheet from "../assets/mascots/chick-run-directions.png";
import { chickDirection, chickDirections } from "../map/chickDirection";
import "./chick-marker.css";

export default function ChickMarker({
  heading = 0,
  cameraBearing = 0,
  moving = false,
  uncertain = false,
  size = 76,
}: {
  heading?: number;
  cameraBearing?: number;
  moving?: boolean;
  uncertain?: boolean;
  size?: number;
}) {
  const direction = chickDirection(heading, cameraBearing);
  // Mirror the corresponding east-facing artwork for consistent west-facing views.
  const row = direction > 4 ? 8 - direction : direction;
  // The artwork rows are not evenly spaced. Equal 1/8 crops include the
  // preceding bird's feet (especially NE). Keep each row inside its clear gap.
  const crops = [
    [40, 200],
    [246, 200],
    [451, 210],
    [666, 216],
    [889, 210],
  ];
  const [top, height] = crops[row];
  const style = {
    "--chick-size": `${size}px`,
    "--chick-sheet-height": `${(1774 / height) * 100}%`,
    backgroundImage: `url(${sheet})`,
    backgroundPositionY: `${(top / (1774 - height)) * 100}%`,
    transform: direction > 4 ? "scaleX(-1)" : undefined,
  } as CSSProperties;
  return (
    <span
      className={`chick-marker${uncertain ? " chick-marker--uncertain" : ""}`}
      role="img"
      aria-label={`병아리 · ${chickDirections[direction]}쪽 · ${uncertain ? "위치 확인 중" : moving ? "달리는 중" : "멈춤"}`}
      data-direction={direction}
      data-moving={moving && !uncertain}
    >
      <span className="chick-sprite" style={style} />
    </span>
  );
}
