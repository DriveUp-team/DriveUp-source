import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import Home from "../src/components/Home";
import { DriveUpApiProvider } from "../src/api/ApiContext";
import { createMockDriveUpApi } from "../src/api/mock/mockDriveUpApi";
import "../src/index.css";
import "../src/modern-theme.css";

const api = createMockDriveUpApi();
function Fixture() {
  const [action, setAction] = useState("");
  const [location, setLocation] = useState(false);
  return (
    <DriveUpApiProvider api={api}>
      <div className="app-shell screen-home">
        <aside>
          <div>
            <div className="screen-enter">
              <Home
                origin={{
                  id: "a",
                  name: "출발 예시",
                  address: "합성",
                  latitude: 37,
                  longitude: 127,
                }}
                dest={{
                  id: "b",
                  name: "목적지 예시",
                  address: "합성",
                  latitude: 37.01,
                  longitude: 127.01,
                }}
                stale={false}
                originLocation={{
                  status: location ? "success" : "idle",
                  message: location
                    ? "현재 위치를 확인했어요. 이 문구가 나타나면 하단 카드 크기가 달라져도 터치 영역을 다시 전달해야 해요."
                    : "",
                }}
                prefState={{
                  status: "success",
                  data: {
                    left_turn: 2,
                    uturn: 2,
                    congestion: 2,
                    max_extra_minutes: 10,
                  },
                }}
                onReloadPrefs={() => setAction("retry")}
                onSelectDestination={() => setAction("dest")}
                onCancelLocation={() => setAction("cancel")}
                onLocationSettings={() => setAction("settings")}
                onCompare={() => {
                  setAction("compare");
                  setLocation(true);
                }}
                onPreferences={() => setAction("preferences")}
                onQuickPlace={(slot) => setAction(slot)}
                navigation={
                  <nav className="app-nav" data-native-map-overlay>
                    {["홈", "검색", "기록", "내 정보"].map((name) => (
                      <button key={name} onClick={() => setAction(name)}>
                        {name}
                      </button>
                    ))}
                  </nav>
                }
              />
            </div>
          </div>
        </aside>
      </div>
      <output data-last-action hidden>
        {action}
      </output>
    </DriveUpApiProvider>
  );
}
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Fixture />
  </StrictMode>,
);
