import { useEffect, useRef, useState } from "react";
import { Button, LoadingStatus, Notice } from "../components/ui";
import MemberLiveGuidanceScreen from "../components/MemberLiveGuidanceScreen";
import { nativeRequest } from "../lib/native";
import { ApiError } from "../api/errors";
import type { RouteCandidate } from "../types/driveUp";
import type { MemberNavigationEntry } from "./MemberNavigationScreen";
import { MemberTripResult } from "./MemberHistoryScreen";
import { activeDestinationName, rememberDestination } from "./activeDestination";
import {
  isMemberNavigationEnded,
  parseMemberNavigationAttempt,
  type MemberNavigationAttempt,
  type MemberNavigationClient,
} from "./memberNavigation";
import {
  parsePreparedGuidance,
  type PreparedGuidance,
} from "./memberNativeGuidance";

export default function NativeMemberNavigationScreen({
  client,
  entry,
  startRequested = false,
  onBack,
  onHistory,
}: {
  client: MemberNavigationClient;
  entry: MemberNavigationEntry;
  startRequested?: boolean;
  onBack: () => void;
  onHistory: () => void;
}) {
  const [owner] = useState(() =>
    "selection" in entry ? entry.selection.requestId : crypto.randomUUID(),
  );
  const [prepared, setPrepared] = useState<PreparedGuidance | null>(null);
  const [attempt, setAttempt] = useState<MemberNavigationAttempt | null>(
    "attempt" in entry ? entry.attempt : null,
  );
  const [savedNow, setSavedNow] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(true);
  const [aborting, setAborting] = useState(false);
  const [reload, setReload] = useState(0);
  const alive = useRef(false);
  const retiring = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    alive.current = true;
    if (retiring.current) clearTimeout(retiring.current);
    const controller = new AbortController();
    setBusy(true);
    setError("");
    void (async () => {
      if ("attempt" in entry) {
        const existing = await client.get(entry.attempt.id, controller.signal);
        if (controller.signal.aborted) return;
        setAttempt(existing);
        if (
          isMemberNavigationEnded(existing) ||
          existing.location_source !== "LIVE"
        )
          return;
      }
      const payload =
        "selection" in entry
          ? {
              owner,
              request_id: entry.selection.requestId,
              search_id: entry.selection.searchId,
              route_id: entry.selection.route.id,
              route_version: 1,
            }
          : { owner, attempt_id: entry.attempt.id };
      let preparedReply: unknown;
      try {
        preparedReply = await nativeRequest(
          "navigation.prepare",
          payload,
          controller.signal,
        );
      } catch (error) {
        if (
          !(error instanceof ApiError) ||
          error.status !== 409 ||
          !("selection" in entry)
        )
          throw error;
        const active = await client.active(controller.signal);
        if (!active) throw error;
        if (
          active.location_source !== "LIVE" ||
          active.search_id !== entry.selection.searchId ||
          active.route_id !== entry.selection.route.id
        )
          throw Error(
            "종료하지 않은 안내가 있어요. 홈에서 이전 안내를 종료한 뒤 다시 시작해 주세요.",
          );
        preparedReply = await nativeRequest(
          "navigation.prepare",
          { owner, attempt_id: active.id },
          controller.signal,
        );
      }
      const value = preparedReply as Record<string, unknown>;
      if (controller.signal.aborted) return;
      const member = parseMemberNavigationAttempt(value?.member_attempt);
      if (
        member.location_source !== "LIVE" ||
        isMemberNavigationEnded(member) ||
        ("attempt" in entry && member.id !== entry.attempt.id) ||
        ("selection" in entry &&
          (member.search_id !== entry.selection.searchId ||
            member.route_id !== entry.selection.route.id))
      )
        throw Error("선택 경로와 회원 안내가 일치하지 않아요.");
      const loaded = parsePreparedGuidance(value, {
        owner,
        search_id: member.search_id,
        route_id: member.route_id,
        route_version: member.route_version,
      });
      setAttempt(member);
      if ("selection" in entry) rememberDestination(member.id, entry.selection.destination.name);
      setPrepared(loaded);
    })()
      .catch((e) => {
        if (!controller.signal.aborted)
          setError(
            e instanceof Error ? e.message : "회원 안내를 준비하지 못했어요.",
          );
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false);
      });
    return () => {
      alive.current = false;
      controller.abort();
      retiring.current = setTimeout(() => {
        if (!alive.current)
          void nativeRequest("navigation.close", { owner }).catch(() => {});
      }, 0);
    };
  }, [entry, client, owner, reload]);
  if (attempt && isMemberNavigationEnded(attempt))
    return (
      <MemberTripResult
        attempt={attempt}
        onBack={onHistory}
        savedNow={savedNow}
      />
    );
  if (prepared && attempt) {
    const selected = "selection" in entry ? entry.selection.route : null;
    const endpoint = prepared.destination ?? prepared.geometry[prepared.geometry.length - 1];
    const destination = "selection" in entry ? entry.selection.destination : {
      ...endpoint, id: attempt.id, address: "",
      name: activeDestinationName(attempt.id) || `${endpoint.latitude.toFixed(4)}°, ${endpoint.longitude.toFixed(4)}°`,
    };
    const route: RouteCandidate = {
      label: "선택 경로",
      left_turn_count: null,
      uturn_count: null,
      congestion: null,
      ...selected,
      id: prepared.route_id,
      duration_sec: prepared.duration_sec,
      distance_m: prepared.distance_m,
      geometry: prepared.geometry,
    };
    return (
      <MemberLiveGuidanceScreen
        prepared={prepared}
        attemptId={attempt.id}
        startRequested={startRequested || "attempt" in entry}
        route={route}
        origin={"selection" in entry ? entry.selection.origin : null}
        destination={destination}
        onBack={onBack}
        onEnd={(ended) => {
          setSavedNow(true);
          setAttempt(ended);
        }}
      />
    );
  }
  async function abortExisting() {
    if (!attempt) return;
    setAborting(true);
    setBusy(true);
    setError("");
    try {
      const ended = await client.finish(attempt, { outcome: "ABORTED" });
      setSavedNow(true);
      setAttempt(ended);
    } catch (e) {
      setError(e instanceof Error ? e.message : "종료를 확인하지 못했어요.");
    } finally {
      setBusy(false);
      setAborting(false);
    }
  }
  return (
    <section className="screen member-history-screen">
      <header className="member-history-header">
        <Button variant="ghost" onClick={onBack}>
          돌아가기
        </Button>
        <h1>길안내</h1>
      </header>
      {busy && (
        <LoadingStatus>
          {aborting ? "길안내를 종료하는 중…" : "선택한 경로의 안내를 연결하는 중…"}
        </LoadingStatus>
      )}
      {error && (
        <Notice tone="error" title="안내 연결 확인">
          {error}
        </Notice>
      )}
      {!busy && error && (
        <Button onClick={() => setReload((v) => v + 1)}>다시 시도</Button>
      )}
      {attempt?.location_source === "REPLAY" && (
        <p>
          브라우저에서 시작한 가상 주행 기록이에요. 실제 GPS 안내를 시작하려면
          이 안내를 중단하고 경로를 다시 선택해 주세요.
        </p>
      )}
      {attempt && (
        <Button
          variant="light"
          disabled={busy}
          onClick={() => void abortExisting()}
        >
          이 안내 중단
        </Button>
      )}
    </section>
  );
}
