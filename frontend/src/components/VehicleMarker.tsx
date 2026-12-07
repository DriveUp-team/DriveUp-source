import ChickMarker from "./ChickMarker";

export default function VehicleMarker({
  rotationDeg,
  cameraBearing = 0,
  moving = false,
  uncertain = false,
}: {
  rotationDeg: number;
  cameraBearing?: number;
  moving?: boolean;
  uncertain?: boolean;
}) {
  return (
    <div
      className={`vehicle-marker${uncertain ? " vehicle-marker--uncertain" : ""}`}
      data-rotation={rotationDeg}
    >
      <div
        className="vehicle-marker__heading"
        style={{ transform: `rotate(${rotationDeg}deg)` }}
      >
        <svg
          className="vehicle-marker__cone"
          width="112"
          height="112"
          viewBox="0 0 112 112"
          aria-hidden="true"
        >
          <path d="M56 56L16 6Q56-9 96 6Z" fill="currentColor" opacity=".15" />
          <circle cx="56" cy="56" r="25" fill="white" opacity=".85" />
        </svg>
      </div>
      <div
        style={{
          position: "absolute",
          top: 14,
          left: 18,
          transform: `rotate(${cameraBearing}deg)`,
          transformOrigin: "38px 42px",
        }}
      >
        <ChickMarker
          heading={rotationDeg}
          cameraBearing={cameraBearing}
          moving={moving}
          uncertain={uncertain}
        />
      </div>
    </div>
  );
}
