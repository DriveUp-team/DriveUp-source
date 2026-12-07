import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import AppDialog from "../components/AppDialog";
import AppIcon from "../components/AppIcon";
import { DemoGuide } from "../components/AppScreens";
import TripSaveStatus from "../components/TripSaveStatus";
import type { TripFinishSnapshot } from "../components/TripResult";
import { Button, LoadingStatus, Notice } from "../components/ui";
import type { Place, RouteCandidate } from "../types/driveUp";
import { MemberTripResult } from "./MemberHistoryScreen";
import { useBackLayer } from "./useScreenBack";
import {
  isMemberNavigationEnded,
  memberRouteFromBundle,
  type MemberGuidanceBundle,
  type MemberLocationSource,
  type MemberNavigationAttempt,
  type MemberNavigationClient,
  type MemberCompletion,
} from "./memberNavigation";

export type MemberReplaySelection = {
  requestId: string;
  searchId: string;
  route: RouteCandidate;
  origin: Place;
  destination: Place;
};
export type MemberNavigationEntry =
  | { selection: MemberReplaySelection; locationSource?: MemberLocationSource }
  | { attempt: MemberNavigationAttempt };

/** This browser flow is explicitly REPLAY. It never submits synthetic fixes as LIVE. */
export default function MemberNavigationScreen({
  client,
  entry,
  onBack,
  onHistory,
}: {
  client: MemberNavigationClient;
  entry: MemberNavigationEntry;
  onBack: () => void;
  onHistory: () => void;
}) {
  const [attempt, setAttempt] = useState<MemberNavigationAttempt | null>(null);
  const [bundle, setBundle] = useState<MemberGuidanceBundle | null>(null);
  const [playing, setPlaying] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const [ending, setEnding] = useState(false);
  const request = useRef<AbortController | null>(null);
  const finishIntent = useRef<MemberCompletion | null>(null);
  const currentAttempt = useRef<MemberNavigationAttempt | null>(null);
  const generation = useRef(0);

  function accept(value: MemberNavigationAttempt) {
    currentAttempt.current = value;
    setAttempt(value);
  }
  useEffect(() => {
    const controller = new AbortController();
    const version = ++generation.current;
    request.current?.abort();
    request.current = controller;
    setBusy(true);
    setError("");
    setBundle(null);
    void (async () => {
      const value =
        "attempt" in entry
          ? await client.get(entry.attempt.id, controller.signal)
          : await client.create(
              {
                request_id: entry.selection.requestId,
                search_id: entry.selection.searchId,
                route_id: entry.selection.route.id,
                location_source: "REPLAY",
              },
              controller.signal,
            );
      if (controller.signal.aborted || version !== generation.current) return;
      accept(value);
      if (
        !isMemberNavigationEnded(value) &&
        value.location_source === "REPLAY"
      ) {
        const loaded = await client.guidance(value, controller.signal);
        if (!controller.signal.aborted && version === generation.current)
          setBundle(loaded);
      }
    })()
      .catch((reason) => {
        if (!controller.signal.aborted && version === generation.current)
          setError(
            reason instanceof Error
              ? reason.message
              : "안내를 불러오지 못했어요.",
          );
      })
      .finally(() => {
        if (request.current === controller) {
          request.current = null;
          setBusy(false);
        }
      });
    return () => {
      ++generation.current;
      controller.abort();
      request.current?.abort();
    };
  }, [client, entry, reload]);

  async function beginReplay() {
    if (!attempt || !bundle || request.current || finishIntent.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError("");
    try {
      const value =
        attempt.state === "READY"
          ? await client.matched(
              attempt,
              {
                ...bundle.geometry[0],
                accuracy_m: 5,
                observed_at_ms: Date.now(),
              },
              controller.signal,
            )
          : await client.get(attempt.id, controller.signal);
      if (controller.signal.aborted) return;
      if (
        value.location_source !== "REPLAY" ||
        value.state !== "NAVIGATING" ||
        value.search_id !== bundle.search_id ||
        value.route_id !== bundle.route_id ||
        value.route_version !== bundle.route_version
      )
        throw new Error("안내 상태가 바뀌었어요. 다시 불러와 주세요.");
      accept(value);
      setPlaying(true);
    } catch (reason) {
      if (!controller.signal.aborted)
        setError(
          reason instanceof Error
            ? reason.message
            : "재생을 시작하지 못했어요.",
        );
    } finally {
      if (request.current === controller) {
        request.current = null;
        setBusy(false);
      }
    }
  }

  async function finish(outcome: MemberCompletion) {
    const value = currentAttempt.current;
    if (!value || request.current) return;
    // Freeze the first explicit intent across retries, and unmount playback before HTTP.
    finishIntent.current ??= outcome;
    setPlaying(false);
    setEnding(true);
    setError("");
    setBusy(true);
    const controller = new AbortController();
    request.current = controller;
    try {
      const ended = await client.finish(
        value,
        { outcome: finishIntent.current },
        controller.signal,
      );
      if (!controller.signal.aborted) accept(ended);
    } catch (reason) {
      if (!controller.signal.aborted)
        setError(
          reason instanceof Error
            ? reason.message
            : "종료 기록을 저장하지 못했어요.",
        );
    } finally {
      if (request.current === controller) {
        request.current = null;
        setBusy(false);
      }
    }
  }
  const endReplay = (result: TripFinishSnapshot) => {
    void finish(
      result.usedReplay && result.replayEndReached
        ? "REPLAY_FINISHED"
        : "ABORTED",
    );
  };

  if (attempt && isMemberNavigationEnded(attempt))
    return (
      <MemberTripResult
        attempt={attempt}
        onBack={onHistory}
        savedNow={ending}
      />
    );

  if (playing && bundle) {
    const route = memberRouteFromBundle(bundle);
    return (
      <DemoGuide
        guides={bundle.guides}
        route={route}
        routes={[route]}
        origin={"selection" in entry ? entry.selection.origin : null}
        destination={"selection" in entry ? entry.selection.destination : null}
        mapSource="REAL"
        onBack={onBack}
        onEnd={endReplay}
      />
    );
  }
  return (
    <section
      className="flex flex-col gap-4 p-5"
      aria-label="회원 경로 재생 준비"
    >
      <button
        className="min-h-11 self-start font-semibold text-route"
        onClick={onBack}
      >
        ← 홈으로 돌아가기
      </button>
      <h1 className="text-xl font-bold">
        {ending ? "안내 종료" : "선택 경로 확인"}
      </h1>
      {error && !ending && <Notice tone="error" title={error} />}
      {ending ? (
        error ? (
          <Notice
            tone="error"
            title="주행 기록 저장을 확인하지 못했어요"
            action={
              <Button onClick={() => void finish(finishIntent.current!)}>
                종료 저장 다시 시도
              </Button>
            }
          >
            {error}
          </Notice>
        ) : (
          <TripSaveStatus />
        )
      ) : (
        <>
          {attempt?.location_source === "LIVE" ? (
            <Notice tone="info" title="진행 중인 실제 위치 안내가 있어요">
              이 브라우저에서 위치와 음성을 자동으로 다시 시작하지 않아요. 기존
              안내 기기에서 상태를 확인하거나 아래에서 안내를 중단해 주세요.
            </Notice>
          ) : (
            <Notice tone="info" title="회원 경로 가상 재생">
              선택한 경로의 저장된 안내를 확인하고 재생 기록을 회원 계정에
              저장해요. 실제 GPS·음성 안내나 경험치 지급은 시작하지 않아요.
            </Notice>
          )}
          {bundle && (
            <p className="text-sm text-muted">
              저장된 안내 {bundle.guides.length}개 · 같은 선택 경로로 재생해요.
            </p>
          )}
          {busy && <LoadingStatus>안내 정보를 확인하고 있어요…</LoadingStatus>}
          {error && (
            <Button
              variant="light"
              disabled={busy}
              onClick={() => setReload((value) => value + 1)}
            >
              안내 다시 불러오기
            </Button>
          )}
          {bundle && (
            <Button
              loading={busy}
              disabled={!!error}
              onClick={() => void beginReplay()}
            >
              가상 재생 시작
            </Button>
          )}
          {attempt && (
            <Button
              variant="ghost"
              disabled={busy}
              onClick={() => void finish("ABORTED")}
            >
              이 안내 중단
            </Button>
          )}
          <p className="text-sm leading-6 text-muted">
            재생이 끝나도 안내 화면은 유지돼요. 안내 종료를 누르면 결과를 확인할
            수 있어요. 돌아가면 미종료 안내는 홈에서 다시 확인할 수 있어요.
          </p>
        </>
      )}
    </section>
  );
}

export function MemberActiveNotice({
  client,
  onOpen,
  onDialogVisibilityChange,
  deferredAttemptId,
  onDeferAttempt,
  suspended,
}: {
  client: MemberNavigationClient;
  onOpen: (attempt: MemberNavigationAttempt) => void;
  onDialogVisibilityChange: (open: boolean) => void;
  deferredAttemptId: string | null;
  onDeferAttempt: (id: string | null) => void;
  suspended: boolean;
}) {
  const [attempt, setAttempt] = useState<MemberNavigationAttempt | null>(null);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const [ending, setEnding] = useState(false);
  const [endError, setEndError] = useState("");
  const finishing = useRef<AbortController | null>(null);
  const reopen = useRef<HTMLButtonElement>(null);
  const dismissed = attempt !== null && attempt.id === deferredAttemptId;
  const showDialog = Boolean(attempt && !dismissed && !suspended);
  const dismiss = useCallback(() => {
    if (attempt && !finishing.current) onDeferAttempt(attempt.id);
  }, [attempt, onDeferAttempt]);

  useBackLayer(showDialog ? dismiss : null);
  useLayoutEffect(() => {
    if (!showDialog) return;
    onDialogVisibilityChange(true);
    return () => onDialogVisibilityChange(false);
  }, [showDialog, onDialogVisibilityChange]);
  useLayoutEffect(() => {
    if (dismissed) reopen.current?.focus({ preventScroll: true });
  }, [dismissed]);

  useEffect(() => {
    const controller = new AbortController();
    setFailed(false);
    setAttempt(null);
    setEnding(false);
    setEndError("");
    void client
      .active(controller.signal)
      .then((value) => {
        if (!controller.signal.aborted) setAttempt(value);
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => {
      controller.abort();
      finishing.current?.abort();
      finishing.current = null;
    };
  }, [client, retry]);

  async function endAttempt(target: MemberNavigationAttempt) {
    if (finishing.current) return;
    const controller = new AbortController();
    finishing.current = controller;
    setEnding(true);
    setEndError("");
    try {
      const current = await client.get(target.id, controller.signal);
      if (controller.signal.aborted) return;
      if (!isMemberNavigationEnded(current)) {
        const ended = await client.finish(
          current,
          { outcome: "ABORTED" },
          controller.signal,
        );
        if (!isMemberNavigationEnded(ended))
          throw new Error("Termination was not acknowledged");
      }
      if (!controller.signal.aborted) setAttempt(null);
    } catch {
      if (!controller.signal.aborted)
        setEndError("안내 종료를 확인하지 못했어요. 다시 시도해 주세요.");
    } finally {
      if (finishing.current === controller) {
        finishing.current = null;
        setEnding(false);
      }
    }
  }

  if (failed)
    return (
      <Notice
        tone="error"
        title="지난 안내 상태를 확인하지 못했어요"
        action={
          <Button
            variant="light"
            onClick={() => setRetry((value) => value + 1)}
          >
            다시 확인
          </Button>
        }
      >
        다시 요청해 확인할 수 있어요.
      </Notice>
    );
  if (!attempt || suspended) return null;
  return showDialog ? (
    <AppDialog
      title="종료하지 않은 안내가 있어요"
      description={
        attempt.location_source === "LIVE"
          ? "지난 안내를 확인하거나 바로 종료할 수 있어요."
          : "이전 안내를 종료한 뒤 새 경로를 시작할 수 있어요."
      }
      icon="history"
      onCancel={dismiss}
    >
      {(import.meta.env.DEV || attempt.location_source === "LIVE") && (
        <Button type="button" disabled={ending} onClick={() => onOpen(attempt)}>
          안내 확인
        </Button>
      )}
      <Button
        type="button"
        variant="light"
        className="guidance-end-button"
        loading={ending}
        onClick={() => void endAttempt(attempt)}
      >
        안내 종료
      </Button>
      {endError && (
        <p className="text-sm text-error" role="alert">
          {endError}
        </p>
      )}
      <Button type="button" variant="ghost" disabled={ending} onClick={dismiss}>
        나중에
      </Button>
    </AppDialog>
  ) : (
    <button
      ref={reopen}
      type="button"
      data-action="chip"
      aria-haspopup="dialog"
      onClick={() => onDeferAttempt(null)}
      className="inline-flex min-h-11 w-fit items-center gap-2 rounded-pill border border-line bg-panel px-3 text-sm font-semibold text-route"
    >
      <AppIcon name="history" size={16} />
      미종료 안내 다시 확인
    </button>
  );
}
