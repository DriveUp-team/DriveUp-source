import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { NativeAuthRoot } from "../src/auth/nativeEntry";
import { createNativeMemberApi } from "../src/api/nativeMemberApi";
import { createNativeApi } from "../src/api/nativeDriveUpApi";
import { nativeRequest } from "../src/lib/native";
import { DriveUpApiProvider } from "../src/api/ApiContext";
import NativeMemberNavigationScreen from "../src/navigation/NativeMemberNavigationScreen";
import MemberHistoryScreen from "../src/navigation/MemberHistoryScreen";
import type { MemberNavigationEntry } from "../src/navigation/MemberNavigationScreen";
import { useScreenBack } from "../src/navigation/useScreenBack";
import "../src/index.css";
const api = createNativeMemberApi(() => true, "synthetic-history");
window.addEventListener("qa-delayed-native-call", () => {
  void nativeRequest("qa.delayed401").catch(() => {});
});
const route = {
  id: "route-1",
  label: "합성 경로",
  geometry: [
    { latitude: 37, longitude: 127 },
    { latitude: 37.01, longitude: 127 },
  ],
  distance_m: 1100,
  duration_sec: 300,
  left_turn_count: 1,
  uturn_count: 0,
  congestion: null,
};
const entry: MemberNavigationEntry = {
  selection: {
    requestId: "synthetic-request-1",
    searchId: "search-1",
    route,
    origin: { id: "a", name: "출발", address: "합성", ...route.geometry[0] },
    destination: {
      id: "b",
      name: "도착",
      address: "합성",
      ...route.geometry[1],
    },
  },
};
function GuidanceFixture() {
  const [screen, setScreen] = useState("guide");
  useScreenBack(screen === "closed" ? null : () => setScreen("closed"));
  return (
    <DriveUpApiProvider api={api}>
      {screen === "guide" ? (
        <NativeMemberNavigationScreen
          entry={entry}
          client={api.navigation!}
          startRequested={new URLSearchParams(location.search).has(
            "auto-start",
          )}
          onBack={() => setScreen("closed")}
          onHistory={() => setScreen("history")}
        />
      ) : screen === "history" ? (
        <MemberHistoryScreen client={api.navigation!} />
      ) : (
        <h1>안내 화면 닫힘</h1>
      )}
    </DriveUpApiProvider>
  );
}
function Fixture() {
  return new URLSearchParams(location.search).has("auth") ? (
    <NativeAuthRoot nativeApi={createNativeApi()} />
  ) : (
    <GuidanceFixture />
  );
}
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Fixture />
  </StrictMode>,
);
