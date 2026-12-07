import { useCallback, useEffect, useId, useRef, useState } from "react";
import Mascot from "./Mascot";
import { useDriveUpApi } from "../api/ApiContext";
import { usePlaceSearch } from "../hooks/usePlaceSearch";
import { isSamePlace, type Place } from "../types/driveUp";
import { errorMessage } from "./errorMessage";
import { Button, IconBtn, LoadingStatus, Notice, SampleTag } from "./ui";
import { parsePlace } from "../api/http/contract";
import { ApiError } from "../api/errors";
import { isNativeApp } from "../lib/native";
import { LatestRequest } from "../lib/latestRequest";
import SearchStart, { SearchTip } from "./SearchStart";
import AppIcon from "./AppIcon";
import { useSearchHistory } from "../lib/searchHistory";

export type Target = "origin" | "dest";

/** 출발지·목적지 검색 공용 컴포넌트. 데이터는 usePlaceSearch → DriveUpApi.searchPlaces 로만 받는다. */
export default function PlaceSearch({
  target,
  placeLabel,
  otherPlace,
  onPick,
  onBack,
}: {
  target: Target;
  placeLabel?: string;
  otherPlace: Place | null;
  onPick: (p: Place) => void;
  onBack: () => void;
}) {
  const { source } = useDriveUpApi();
  const { state: remoteState, search, reset } = usePlaceSearch();
  const [q, setQ] = useState("");
  const [recentOpen, setRecentOpen] = useState(false);
  const recentId = useId();
  const recent = useSearchHistory();
  const [conflict, setConflict] = useState(false);
  const replay =
    import.meta.env.DEV &&
    import.meta.env.VITE_DRIVEUP_REPLAY === "true" &&
    !isNativeApp();
  const [places, setPlaces] = useState<Place[] | "error" | null>(null);
  const replayRequest = useRef(new LatestRequest());
  const [searched, setSearched] = useState(false);
  const loadReplayPlaces = useCallback(async () => {
    if (replayRequest.current.pending) return;
    const req = replayRequest.current.start();
    setPlaces(null);
    try {
      const response = await fetch("/api/v1/replay/samples", {
        signal: req.signal,
        cache: "no-store",
      });
      if (!response.ok) throw Error("unavailable");
      const data = await response.json();
      if (data.mode !== "REPLAY" || !Array.isArray(data.items))
        throw Error("invalid");
      const choices: Place[] = [];
      for (const sample of data.items) {
        const o = parsePlace(sample.origin, "origin"),
          d = parsePlace(sample.destination, "destination");
        if (target === "origin") choices.push(o);
        else if (
          !otherPlace ||
          (o.latitude === otherPlace.latitude &&
            o.longitude === otherPlace.longitude)
        )
          choices.push(d);
      }
      const unique = new Map(
        choices.map((p) => [`${p.name}:${p.latitude}:${p.longitude}`, p]),
      );
      if (req.isCurrent()) setPlaces([...unique.values()]);
    } catch {
      if (req.isCurrent()) setPlaces("error");
    } finally {
      req.finish();
    }
  }, [target, otherPlace]);
  useEffect(() => {
    if (!replay) return;
    const requests = replayRequest.current;
    void loadReplayPlaces();
    return () => requests.cancel();
  }, [replay, loadReplayPlaces]);
  const showSaved =
    replay &&
    (q.trim() !== "" || searched || (target === "dest" && !!otherPlace));
  const state: typeof remoteState = !replay
    ? remoteState
    : places === "error"
      ? {
          status: "error",
          query: q,
          error: new ApiError(
            "network",
            "저장된 장소 목록을 불러오지 못했어요.",
          ),
        }
      : !places
        ? { status: "loading", query: q }
        : showSaved
          ? {
              status: "success",
              query: q,
              results: places.filter((p) =>
                (p.name + p.address)
                  .replace(/\s/g, "")
                  .includes(q.trim().replace(/\s/g, "")),
              ),
            }
          : { status: "idle" };
  const title = placeLabel ?? (target === "origin" ? "출발지" : "목적지");
  const otherTitle = target === "origin" ? "목적지" : "출발지";

  function run(query = q) {
    setConflict(false);
    if (replay) {
      setSearched(true);
      if (places === "error") void loadReplayPlaces();
      return;
    }
    setRecentOpen(false);
    if (target === "dest") recent.remember(query);
    void search(query);
  }
  function edit(value: string) {
    setQ(value);
    setConflict(false);
    // 표시 중인 결과(또는 진행 중 검색)가 입력과 달라지면 바로 무효화한다
    if (state.status !== "idle" && value.trim() !== state.query) reset();
  }
  function clear() {
    setQ("");
    setConflict(false);
    setSearched(false);
    reset(); // 진행 중 요청 취소 — 늦게 도착한 응답은 반영되지 않음
  }
  function pick(p: Place) {
    if (isSamePlace(otherPlace, p) && !(replay && target === "origin"))
      return setConflict(true);
    onPick(p);
  }

  return (
    <section
      className="place-search flex h-full flex-col"
      aria-labelledby="search-title"
    >
      <header className="flex items-center gap-2 px-4 pt-4 lg:px-8 lg:pt-8">
        <IconBtn
          label="이전 화면으로"
          onClick={onBack}
          className="hover:bg-panel"
        >
          <span className="text-[22px]">←</span>
        </IconBtn>
        <h1 id="search-title" className="text-[22px] font-bold">
          {title} 선택
        </h1>
        <span className="ml-auto">
          <SampleTag />
        </span>
      </header>
      <form
        className="px-5 pt-4 lg:px-8"
        onSubmit={(e) => {
          e.preventDefault();
          run();
        }}
      >
        <label
          htmlFor="q"
          className="mb-2 block text-[15px] font-semibold text-muted"
        >
          {title} 검색
        </label>
        <div
          className={`place-search-input flex items-center gap-1 rounded-pill bg-mist pl-5 pr-1.5 text-ink ${state.status === "error" ? "outline outline-2 outline-error" : ""}`}
        >
          <input
            id="q"
            autoFocus
            value={q}
            onChange={(e) => edit(e.target.value)}
            placeholder="장소 이름이나 주소"
            maxLength={80}
            className="min-h-[52px] min-w-0 flex-1 bg-transparent text-[16px] outline-none placeholder:text-sub"
          />
          {q && (
            <IconBtn
              label="검색어 지우기"
              onClick={clear}
              className="text-sub hover:bg-black/5"
            >
              ✕
            </IconBtn>
          )}
          <button
            data-action="primary"
            type="submit"
            disabled={!q.trim()}
            className="min-h-11 shrink-0 rounded-pill bg-ink px-5 text-[15px] font-semibold text-mist disabled:opacity-40"
          >
            검색
          </button>
        </div>
      </form>

      <div className="place-search-content mt-5 flex-1 space-y-3 overflow-y-auto px-5 pb-8 lg:px-8">
        {!replay &&
          target === "dest" &&
          recent.enabled &&
          state.status === "idle" &&
          !q.trim() && (
            <div className="overflow-hidden rounded-[20px] border border-line bg-white">
              <button
                type="button"
                data-action="quiet"
                aria-expanded={recentOpen}
                aria-controls={recentId}
                className="flex min-h-12 w-full items-center gap-3 px-4 text-left text-sm font-semibold text-ink"
                onClick={() => setRecentOpen(!recentOpen)}
              >
                <span className="grid size-8 place-items-center rounded-xl bg-mist text-route">
                  <AppIcon name="history" size={16} />
                </span>
                <span className="flex-1">최근 검색</span>
                <span
                  aria-hidden="true"
                  className={
                    recentOpen ? "rotate-180 text-muted" : "text-muted"
                  }
                >
                  ⌄
                </span>
              </button>
              <div
                id={recentId}
                hidden={!recentOpen}
                className="border-t border-line"
              >
                {recent.queries.length ? (
                  <ul
                    aria-label="최근 검색어"
                    className="divide-y divide-line px-4"
                  >
                    {recent.queries.map((query) => (
                      <li key={query}>
                        <button
                          type="button"
                          data-action="quiet"
                          className="min-h-11 w-full break-words py-2 text-left text-sm text-sub"
                          onClick={() => {
                            setQ(query);
                            run(query);
                          }}
                        >
                          {query}
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="px-4 py-3 text-sm text-muted">
                    최근 검색 기록이 없어요.
                  </p>
                )}
              </div>
            </div>
          )}
        {replay && (
          <p className="text-[14px] text-muted">
            저장된 도로 정보에서 선택할 수 있는 장소예요. 최신 교통 정보는
            아니에요.
            {target === "dest" && otherPlace
              ? " 선택한 출발지에서 확인된 목적지를 보여드려요."
              : ""}
          </p>
        )}
        {state.status === "idle" && source.kind !== "mock" && <SearchTip />}
        {import.meta.env.DEV &&
          source.kind === "native" &&
          !source.accountScoped && (
            <div className="space-y-2">
              <p className="small-note">
                팀 서버에서 검색해요. 예시 모드에서는 ‘연습 출발지’와 ‘연습
                목적지’를 사용할 수 있어요.
              </p>
              <div className="flex gap-2">
                {["연습 출발지", "연습 목적지"].map((s) => (
                  <button
                    data-action="chip"
                    className="native-action"
                    key={s}
                    onClick={() => {
                      setQ(s);
                      run(s);
                    }}
                  >
                    {s}
                  </button>
                ))}
              </div>
            </div>
          )}
        {conflict && (
          <Notice tone="warn" title="출발지와 목적지가 같아요">
            {otherTitle}로 이미 선택한 장소예요. 다른 장소를 골라 주세요.
          </Notice>
        )}
        {state.status === "idle" && source.kind === "mock" && (
          <SearchStart
            demo={source.demo}
            onSearch={(query) => {
              setQ(query);
              run(query);
            }}
          />
        )}
        {state.status === "loading" && (
          <LoadingStatus>
            {replay
              ? "저장된 장소 목록을 불러오는 중…"
              : `‘${state.query}’ 장소를 찾고 있어요…`}
          </LoadingStatus>
        )}
        {state.status === "error" && (
          <>
            <Mascot pose="retry" className="state-mascot" />
            <Notice
              tone="error"
              title="장소를 불러오지 못했어요"
              action={
                <Button variant="light" onClick={() => run(state.query)}>
                  다시 시도
                </Button>
              }
            >
              {errorMessage(state.error)}
            </Notice>
          </>
        )}
        {state.status === "success" && state.results.length === 0 && (
          <>
            <Mascot pose="empty" className="state-mascot" />
            <Notice tone="info" title="검색 결과가 없어요">
              ‘{state.query}’와 일치하는 장소가 없어요. 다른 이름이나 주소로
              검색해 보세요.
            </Notice>
          </>
        )}
        {state.status === "success" && state.results.length > 0 && (
          <>
            <p className="text-[14px] text-muted" aria-live="polite">
              ‘{state.query}’ 검색 결과 {state.results.length}곳
            </p>
            <ul
              className="divide-y divide-line overflow-hidden rounded-card bg-panel"
              aria-label="검색 결과"
            >
              {state.results.map((p) => (
                <li key={p.id}>
                  <button
                    data-action="card"
                    type="button"
                    data-place-name={p.name}
                    onClick={() => pick(p)}
                    className="flex min-h-[68px] w-full items-center gap-4 px-5 py-3 text-left hover:bg-line/60"
                  >
                    <span
                      aria-hidden
                      className="grid size-10 shrink-0 place-items-center rounded-full bg-mist text-ink"
                    >
                      ⌖
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-[16px] font-semibold">
                        {p.name}
                        {isSamePlace(otherPlace, p) &&
                          !(replay && target === "origin") && (
                            <span className="ml-2 text-[13px] font-medium text-warn">
                              · {otherTitle}로 선택됨
                            </span>
                          )}
                      </span>
                      <span className="block text-[14px] text-muted">
                        {p.address}
                      </span>
                    </span>
                    <span aria-hidden className="text-muted">
                      ›
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </section>
  );
}
