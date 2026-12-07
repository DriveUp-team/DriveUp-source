import { useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { DriveUpApiProvider } from "../src/api/ApiContext";
import { createMockDriveUpApi } from "../src/api/mock/mockDriveUpApi";
import MemberHistoryScreen from "../src/navigation/MemberHistoryScreen";
import {
  createMemberNavigationClient,
  type MemberNavigationAttempt,
} from "../src/navigation/memberNavigation";
import { useScreenBack } from "../src/navigation/useScreenBack";
import "../src/index.css";
function entry(
  id: string,
  state: "REPLAY_FINISHED" | "ARRIVAL_ESTIMATED" | "ABORTED",
): MemberNavigationAttempt {
  const reward =
    state === "REPLAY_FINISHED"
      ? ({ reward_status: "NO_REWARD", awarded_xp: 0 } as const)
      : state === "ARRIVAL_ESTIMATED"
        ? ({ reward_status: "AWARDED", awarded_xp: 20 } as const)
        : ({ reward_status: "NOT_CONNECTED" } as const);
  return {
    id,
    search_id: "synthetic-search",
    route_id: "synthetic-route",
    route_version: 1,
    reroute_generation: 0,
    state,
    location_source: state === "REPLAY_FINISHED" ? "REPLAY" : "LIVE",
    started_at: "2026-11-08T10:00:00Z",
    finished_at: "2026-11-08T10:01:00Z",
    completion_id: `navigation-completion/${id}`,
    completion_kind: state,
    route_source: "REAL",
    distance_m: 3200,
    duration_sec: 600,
    distance_kind: "PLANNED_ROUTE",
    location_evidence: "CLIENT_REPORTED",
    ...reward,
    resume_requires_location_check: false,
  };
}
function Fixture() {
  const [open, setOpen] = useState(true);
  const client = useMemo(() => {
    let first = true;
    return createMemberNavigationClient(async (path) => {
      if (first) {
        first = false;
        throw Error("Synthetic unavailable");
      }
      return path.includes("before=")
        ? {
            items: [
              entry("second", "ARRIVAL_ESTIMATED"),
              {
                ...entry("detailed", "ARRIVAL_ESTIMATED"),
                driven_distance_m: 432,
                driven_distance_partial: true,
                reward_status: "AWARDED",
                awarded_xp: 25,
                reward_breakdown: [
                  { kind: "arrival", count: 1, xp: 20 },
                  { kind: "school_speed_compliant", count: 1, xp: 5 },
                ],
              },
              entry("legacy", "ABORTED"),
            ],
            next_cursor: null,
          }
        : { items: [entry("first", "REPLAY_FINISHED")], next_cursor: 2 };
    });
  }, []);
  useScreenBack(open ? () => setOpen(false) : null);
  return (
    <div className="phone-shell">
      {open ? <MemberHistoryScreen client={client} /> : <h1>합성 홈</h1>}
    </div>
  );
}
createRoot(document.getElementById("root")!).render(
  <DriveUpApiProvider api={createMockDriveUpApi()}>
    <Fixture />
  </DriveUpApiProvider>,
);
