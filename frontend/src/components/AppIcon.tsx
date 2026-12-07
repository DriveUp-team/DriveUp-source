import type { CSSProperties } from "react";
import { incidentGlyphs } from "../map/routeIncidents";

const paths = {
  ...incidentGlyphs,
  wheel:
    "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Zm-8.5 7h5l2.5 3v7m9.5-10h-5L13 13v7m-2-7h2",
  book: "M12 6v15m0-15c-2.2-2-5.2-2.5-9-2v14c3.9-.5 6.8.2 9 2.5 2.2-2.3 5.1-3 9-2.5V4c-3.8-.5-6.8 0-9 2Z",
  help: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Zm-2.5 6a2.6 2.6 0 0 1 5.1.5c0 2-2.6 2.3-2.6 4.4m0 2.6h.01",
  community: "M4 4h16v12H9l-5 4V4Zm4 5h8m-8 3h5",
  home: "m3 10 9-7 9 7v10a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1Z",
  school: "m2 9 10-5 10 5-10 5-10-5Zm4 2v6c4 3 8 3 12 0v-6M22 9v7",
  work: "M8 6V4h8v2M4 7h16a1 1 0 0 1 1 1v12H3V8a1 1 0 0 1 1-1Zm-1 6h18M10 12v3h4v-3",
  star: "m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-3-5.6 3 1.1-6.2L3 9.6l6.2-.9Z",
  search: "M10.5 3a7.5 7.5 0 1 0 0 15 7.5 7.5 0 0 0 0-15ZM16 16l5 5",
  history: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Zm0 4v5l3 2",
  user: "M12 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8ZM4 21v-3a5 5 0 0 1 5-5h6a5 5 0 0 1 5 5v3",
  locate:
    "M12 5a7 7 0 1 0 0 14 7 7 0 0 0 0-14Zm0 4a3 3 0 1 0 0 6 3 3 0 0 0 0-6ZM12 2v3m0 14v3M2 12h3m14 0h3",
  swap: "M7 20V4m-4 4 4-4 4 4m6-4v16m-4-4 4 4 4-4",
  settings: "M4 6h7m4 0h5M4 12h3m4 0h9M4 18h11m4 0h1M11 3v6m-4 0v6m8 0v6",
  parking:
    "M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Zm4 14V7h4a3 3 0 0 1 0 6H9",
  bulb: "M9 18h6m-5 3h4M8 14a6 6 0 1 1 8 0c-1 1-1 2-1 2H9s0-1-1-2Z",
} as const;

export default function AppIcon({
  name,
  size = 20,
  style,
}: {
  name: keyof typeof paths;
  size?: number;
  style?: CSSProperties;
}) {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      style={style}
    >
      <path d={paths[name]} />
    </svg>
  );
}
