import "./current-location-marker.css";

/** The GPS fix stays at the centre of the dot, including when the bearing is shown. */
export function createCurrentLocationMarker({
  heading,
}: { heading?: number } = {}) {
  const marker = document.createElement("span");
  marker.className = "driveup-location-marker";
  marker.setAttribute("role", "img");
  marker.setAttribute("aria-label", "내 위치");

  const dot = document.createElement("span");
  dot.className = "driveup-location-dot";
  dot.setAttribute("aria-hidden", "true");
  if (
    heading !== undefined &&
    Number.isFinite(heading) &&
    heading >= 0 &&
    heading < 360
  ) {
    const pointer = document.createElement("span");
    pointer.className = "driveup-location-bearing";
    pointer.style.transform = `rotate(${heading}deg)`;
    dot.append(pointer);
  }
  marker.append(dot);
  return marker;
}
