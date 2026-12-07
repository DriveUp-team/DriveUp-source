import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import NativeGuidanceScreen from "../src/navigation/NativeGuidanceScreen";
import type { TripFinishSnapshot } from "../src/components/TripResult";
import type { LoadedGuidance } from "../src/navigation/nativeGuidance";
import ConnectedGrowth from "../src/components/ConnectedGrowth";
import { DriveUpApiProvider } from "../src/api/ApiContext";
import { createNativeApi } from "../src/api/nativeDriveUpApi";
import "../src/index.css";
const initial: LoadedGuidance = {
  token: "qa-token",
  search_id: "s",
  route_id: "r",
  route_version: 1,
  sequence: 1,
  location_source: "NONE",
  state: "READY",
  detail: "합성 시험 자료",
  progress: null,
  remaining_geometry_m: null,
  eta_sec: null,
  position: null,
  next_guide: null,
  voice: { ready: false, muted: false, status: "준비 전" },
  geometry: [
    { latitude: 37, longitude: 127 },
    { latitude: 37.01, longitude: 127 },
  ],
  distance_m: 1100,
  duration_sec: 300,
  live_available: true,
};
const route = {
  id: "r",
  label: "합성 경로",
  geometry: initial.geometry,
  distance_m: 1100,
  duration_sec: 300,
  left_turn_count: 1,
  uturn_count: 0,
  congestion: null,
};
function Fixture() {
  const [show, setShow] = useState(true);
  const [finish, setFinish] = useState<TripFinishSnapshot | null>(null);
  if (new URLSearchParams(location.search).has("growth"))
    return (
      <DriveUpApiProvider api={createNativeApi()}>
        <ConnectedGrowth />
      </DriveUpApiProvider>
    );
  if (finish)
    return <output aria-label="종료 결과">{JSON.stringify(finish)}</output>;
  return show ? (
    <NativeGuidanceScreen
      initial={initial}
      selectedRoute={route}
      onBack={() => setShow(false)}
      onEnd={setFinish}
    />
  ) : (
    <h1>QA 화면 닫힘</h1>
  );
}
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Fixture />
  </StrictMode>,
);
