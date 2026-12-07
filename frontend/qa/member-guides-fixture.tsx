import { createRoot } from "react-dom/client";
import { DemoGuide } from "../src/components/AppScreens";
import "../src/index.css";
const guides = [
  { text: "합성 출발 안내", route_distance_m: 0 },
  { text: "합성 중간 안내 A", route_distance_m: 500 },
  { text: "합성 중간 안내 B", route_distance_m: 800 },
  { text: "합성 목적지 안내", route_distance_m: 1000 },
];
createRoot(document.getElementById("root")!).render(
  <DemoGuide
    origin={null}
    destination={null}
    routes={[]}
    mapSource="REAL"
    guides={guides}
    route={{
      id: "synthetic",
      label: "합성 경로",
      geometry: [0, 0.0025, 0.005, 0.0075, 0.01].map((longitude) => ({
        latitude: 0,
        longitude,
      })),
      traffic_segments: [
        { start_index: 0, end_index: 1, level: "clear" },
        { start_index: 2, end_index: 3, level: "slow" },
        { start_index: 3, end_index: 4, level: "heavy" },
      ],
      distance_m: 1000,
      duration_sec: 300,
      left_turn_count: null,
      uturn_count: null,
      congestion: null,
    }}
    onBack={() => {}}
    onEnd={() => {}}
  />,
);
