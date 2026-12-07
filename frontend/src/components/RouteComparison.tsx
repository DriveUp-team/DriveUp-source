import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
} from "react";
import type {
  Place,
  Preferences,
  RouteAnalysis,
  RouteCandidate,
} from "../types/driveUp";
import {
  additionalTimeText,
  distanceText,
  minutesText,
  NO_INFO,
  preferredExtraTimeText,
  shortPlaceName,
  tollText,
} from "../lib/format";
import { budgetOverageText, timeDelta } from "../lib/routeDifferences";
import { routePresentation } from "../map/routePresentation";
import {
  incidentDistance,
} from "../map/routeIncidents";
import RouteIncidentDetails, { regionalIncidentNotice } from "./RouteIncidentDetails";
import { useBackLayer } from "../navigation/useScreenBack";
import { Button, IconBtn, LoadingStatus, Notice } from "./ui";
import { errorMessage } from "./errorMessage";
import type { RouteAnalysisState } from "../hooks/useRouteAnalysis";
import "./route-comparison.css";

const panelModes = ["compact", "collapsed", "expanded", "full"] as const;
const graphHintKey = "driveup.compare.graph-hint-seen";
export type ComparisonPanelMode = (typeof panelModes)[number];

type Props = {
  origin: Place | null;
  dest: Place | null;
  state: RouteAnalysisState | null;
  selection: string | null;
  panel: ComparisonPanelMode;
  showAll: boolean;
  prefs: Preferences | null;
  onSelect: (id: string) => void;
  onPanelChange: (panel: ComparisonPanelMode) => void;
  onShowAllChange: (showAll: boolean) => void;
  onShowAllRoutes: () => void;
  onBack: () => void;
  onRetry: () => void;
  onConfirm: () => void;
};

const turns = [
  { label: "좌회전", field: "left_turn_count" },
  { label: "우회전", field: "right_turn_count" },
  { label: "유턴", field: "uturn_count" },
] as const;
const valid = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;
const count = (value: number | null | undefined) =>
  valid(value) && Number.isSafeInteger(value) ? value : null;
const speed = (route: RouteCandidate) => {
  if (
    !valid(route.distance_m) ||
    !valid(route.duration_sec) ||
    route.duration_sec === 0
  )
    return null;
  const value = (route.distance_m / route.duration_sec) * 3.6;
  return valid(value) ? value : null;
};

const routeColor = (routes: RouteCandidate[], id: string) =>
  ({
    "--compare-route": routePresentation(routes, id).color,
  }) as CSSProperties;

function scale(values: (number | null)[], minimumStep: number) {
  const raw = Math.max(0, ...values.map((value) => value ?? 0)) / 3;
  const magnitude = Math.max(
    minimumStep,
    10 ** Math.floor(Math.log10(raw || 1)),
  );
  const step = Math.ceil(Math.max(raw, minimumStep) / magnitude) * magnitude;
  return [0, step, step * 2, step * 3];
}

function CompareChart({
  routes,
  visibleRoutes,
}: {
  routes: RouteCandidate[];
  visibleRoutes: RouteCandidate[];
}) {
  const turnTicks = scale(
    routes.flatMap((route) => turns.map(({ field }) => count(route[field]))),
    1,
  );
  const speedTicks = scale(routes.map(speed), 5);
  const axis = (ticks: number[]) => (
    <div className="compare-axis" aria-hidden="true">
      {ticks.map((tick) => (
        <span key={tick}>{tick}</span>
      ))}
    </div>
  );
  const row = (
    route: RouteCandidate,
    value: number | null,
    maximum: number,
    unit: "회" | "km/h",
  ) => {
    const { letter } = routePresentation(routes, route.id);
    const number =
      value === null
        ? NO_INFO
        : unit === "회"
          ? String(value)
          : value.toFixed(1);
    const width = `${value === null ? 0 : (value / maximum) * 100}%`;
    return (
      <div
        role="listitem"
        aria-label={`${letter} 경로 ${value === null ? NO_INFO : `${number}${unit}`}`}
        className="compare-bar-row"
        key={route.id}
        style={routeColor(routes, route.id)}
      >
        <span className="compare-series" aria-hidden="true">
          {letter}
        </span>
        <div className="compare-bar-line" aria-hidden="true">
          <div
            className={`compare-track${value === null ? " compare-track-empty" : ""}`}
          >
            {value !== null && value > 0 && <span style={{ width }} />}
            <span className="compare-metric" style={{ left: width }}>
              {number}
            </span>
          </div>
        </div>
      </div>
    );
  };

  return (
    <section
      className="compare-chart"
      data-single={visibleRoutes.length === 1}
      aria-label="경로별 비교 그래프"
    >
      <div className="compare-chart-heading">
        <h2>회전 횟수</h2>
        <span>회</span>
      </div>
      {axis(turnTicks)}
      {turns.map(({ label, field }) => (
        <div className="compare-chart-group" key={field}>
          <h3>{label}</h3>
          <div role="list" aria-label={label}>
            {visibleRoutes.map((route) =>
              row(route, count(route[field]), turnTicks[3], "회"),
            )}
          </div>
        </div>
      ))}
      <div className="compare-chart-heading compare-speed-heading">
        <h2>예상 평균속도</h2>
        <span>km/h</span>
      </div>
      {axis(speedTicks)}
      <div className="compare-chart-group compare-speed-group">
        <div role="list" aria-label="예상 평균속도">
          {visibleRoutes.map((route) =>
            row(route, speed(route), speedTicks[3], "km/h"),
          )}
        </div>
      </div>
    </section>
  );
}

const roadTypes = [
  ["expressway_pct", "고속도로"],
  ["national_pct", "일반국도"],
  ["other_pct", "기타 도로"],
  ["unknown_pct", "미확인"],
] as const;

function RoadMixComparison({ routes, visibleRoutes }: {
  routes: RouteCandidate[];
  visibleRoutes: RouteCandidate[];
}) {
  const title = useId();
  const overview = visibleRoutes.length > 1;
  const fields = roadTypes.filter(([key]) =>
    key === "expressway_pct" || key === "national_pct" ||
    visibleRoutes.some((route) => (route.road_mix?.[key] ?? 0) > 0));
  return (
    <section className="compare-road-mix" aria-labelledby={title}>
      <h2 id={title}>도로 비율</h2>
      {overview && visibleRoutes.some((route) => route.road_mix) && (
        <ul className="compare-road-values compare-road-legend" aria-label="도로 종류">
          {fields.map(([key, label]) => <li key={key} data-kind={key}>{label}</li>)}
        </ul>
      )}
      {visibleRoutes.map((route) => {
        const mix = route.road_mix;
        const { letter } = routePresentation(routes, route.id);
        const routeFields = fields.filter(([key]) =>
          key === "expressway_pct" || key === "national_pct" || (mix?.[key] ?? 0) > 0);
        return (
          <section key={route.id} className="compare-road-row" aria-label={`후보 ${letter} 도로 비율`}>
            <h3 style={routeColor(routes, route.id)}>후보 {letter}</h3>
            {mix ? (
              <>
                <div className="compare-road-bar"
                  role={overview ? "img" : undefined}
                  aria-label={overview ? routeFields.map(([key, label]) => `${label} ${mix[key]}%`).join(", ") : undefined}
                  aria-hidden={overview ? undefined : true}>
                  {routeFields.map(([key]) => (
                    <span key={key} data-kind={key} style={{ width: `${mix[key]}%` }} />
                  ))}
                </div>
                {!overview && (
                  <dl className="compare-road-values">
                    {routeFields.map(([key, label]) => (
                      <div key={key} data-kind={key}>
                        <dt>{label}</dt>
                        <dd>{mix[key]}%</dd>
                      </div>
                    ))}
                  </dl>
                )}
              </>
            ) : (
              <p>도로 비율 정보 없음</p>
            )}
          </section>
        );
      })}
    </section>
  );
}

const hotspotKinds = { 보행어린이: "어린이 보행", 보행노인: "고령자 보행", 자전거: "자전거" };

function AccidentHotspotComparison({ routes, visibleRoutes }: {
  routes: RouteCandidate[];
  visibleRoutes: RouteCandidate[];
}) {
  const title = useId();
  return (
    <section className="compare-hotspots" aria-labelledby={title}>
      <h2 id={title}>사고 다발 구간</h2>
      {visibleRoutes.map((route) => {
        const { letter } = routePresentation(routes, route.id);
        const report = route.accident_hotspots;
        const label = `후보 ${letter}`;
        if (!report?.items.length) {
          return (
            <div key={route.id} className="compare-hotspot-row">
              <strong style={routeColor(routes, route.id)}>{label}</strong>
              <span>{report ? "해당 구간 없음" : "정보 없음"}</span>
            </div>
          );
        }
        return (
          <details key={route.id} className="compare-hotspot-row" open>
            <summary>
              <strong style={routeColor(routes, route.id)}>{label}</strong>
              <span>{report.items.length}곳</span>
            </summary>
            <ul>
              {report.items.map((item) => (
                <li key={item.id}>
                  <strong>{item.name}</strong>
                  <span>
                    {item.distance_m === 0 ? "출발 지점" : `출발 후 약 ${incidentDistance(item.distance_m)}`}
                    {" · "}{hotspotKinds[item.kind]} 사고 {item.accident_count}건
                  </span>
                </li>
              ))}
            </ul>
          </details>
        );
      })}
    </section>
  );
}

function ComparisonCriteria({
  data,
  prefs,
  onClose,
}: {
  data: RouteAnalysis;
  prefs: Preferences | null;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  useBackLayer(onClose);
  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element) return;
    element.showModal();
    return () => element.close();
  }, []);

  const rankedByPreference = data.score_version === "driveup-preference-v1";
  return (
    <dialog
      ref={dialog}
      className="compare-criteria"
      data-native-map-overlay
      aria-labelledby={title}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <div className="compare-criteria-sheet">
        <header>
          <h2 id={title}>비교 기준</h2>
          <IconBtn label="비교 기준 닫기" onClick={onClose}>
            ×
          </IconBtn>
        </header>
        <div className="compare-criteria-method">
          <dl>
            <div>
              <dt>경로를 고르는 기준</dt>
              <dd>
                {rankedByPreference
                  ? "같은 길을 하나로 합친 뒤 예상 시간이 짧은 경로를 최대 3개 골라요. 부담 점수가 낮은 순서로 보여주고, 동점이면 예상 시간이 짧은 길이 먼저 나와요."
                  : "경로마다 예상 시간, 회전 횟수, 통행료를 비교할 수 있어요."}
              </dd>
            </div>
            {rankedByPreference && (
              <div>
                <dt>부담 점수</dt>
                <dd>좌·우회전, 유턴, 복잡 안내, 혼잡에 내 운전 성향을 반영해요. 정보가 부족한 항목은 모든 후보의 계산에서 빼요.</dd>
              </div>
            )}
            <div>
              <dt>예상 평균속도</dt>
              <dd>경로 거리를 예상 소요 시간으로 나눠 계산해요.</dd>
            </div>
            <div>
              <dt>도로 비율</dt>
              <dd>
                전체 거리에서 고속도로와 일반국도가 차지하는 비율이에요. 도시고속화도로와 지방도 등은 기타 도로에 포함하고, 분류가 어려운 구간은 미확인으로 표시해요.
              </dd>
            </div>
            <div>
              <dt>사고 다발 구간</dt>
              <dd>공식 자료에 등록된 어린이·고령자 보행 및 자전거 사고 다발지역 중 경로가 통과하는 곳을 보여줘요.</dd>
            </div>
          </dl>
        </div>
        <section className="compare-allowance">
          <h3>이번 경로의 추가 허용시간</h3>
          <strong>
            {valid(data.allowed_extra_sec)
              ? `최대 ${additionalTimeText(data.allowed_extra_sec)}`
              : NO_INFO}
          </strong>
          {prefs && <p>내 설정 {preferredExtraTimeText(prefs)}</p>}
          <p>초과 시간은 후보에 표시해요. 허용시간을 30분 이상 넘으면 비교에서 제외해요.</p>
        </section>
      </div>
    </dialog>
  );
}

export default function RouteComparison({
  origin,
  dest,
  state,
  selection,
  panel,
  showAll,
  prefs,
  onSelect,
  onPanelChange,
  onShowAllChange,
  onShowAllRoutes,
  onBack,
  onRetry,
  onConfirm,
}: Props) {
  const [criteriaOpen, setCriteriaOpen] = useState(false);
  const [detailsView, setDetailsView] = useState<"graph" | "road">("graph");
  const [hintSeen, setHintSeen] = useState(() => {
    try { return sessionStorage.getItem(graphHintKey) === "1"; }
    catch { return false; }
  });
  const scroller = useRef<HTMLDivElement>(null);
  const gesture = useRef<{ id: number; start: number } | null>(null);
  const handledDrag = useRef(false);
  const previousSelection = useRef(selection);
  const contentId = useId();
  const data = state?.status === "success" ? state.data : null;
  const routes = data?.routes ?? [];
  const selected = selection;
  const expanded = panel === "expanded" || panel === "full";
  const compact = panel === "compact";
  const fastest = routes.find((route) => route.id === data?.fastest_route_id);
  const rankedByPreference = data?.score_version === "driveup-preference-v1";
  const selectedRoute = routes.find((route) => route.id === selected);
  const validSelection = selectedRoute !== undefined;
  const all = showAll && routes.length > 1;
  const comparisonRoutes = selectedRoute && !all ? [selectedRoute] : routes;
  const hasLiveCoverage = comparisonRoutes.some(({ incidents }) =>
    incidents?.status === "available" || (incidents?.items.length ?? 0) > 0);
  const closeCriteria = useRef(() => setCriteriaOpen(false)).current;

  useLayoutEffect(() => {
    if (previousSelection.current === selection) return;
    previousSelection.current = selection;
    if (scroller.current && (expanded || selection === null))
      scroller.current.scrollTop = 0;
  }, [expanded, selection]);

  function dismissGraphHint() {
    setHintSeen(true);
    try { sessionStorage.setItem(graphHintKey, "1"); } catch { /* The hint still closes in this view. */ }
  }

  const movePanel = (next: ComparisonPanelMode | undefined) => {
    if (!next || (next === "compact" && routes.length === 0)) return;
    onPanelChange(next);
    if ((next === "expanded" || next === "full") && routes.length) {
      if (!hintSeen) dismissGraphHint();
    }
    if (next === "collapsed" || next === "compact")
      scroller.current?.scrollTo({ top: 0 });
  };
  const stepPanel = (step: -1 | 1) =>
    movePanel(panelModes[panelModes.indexOf(panel) + step]);
  const finishGesture = (event: PointerEvent<HTMLButtonElement>) => {
    const value = gesture.current;
    gesture.current = null;
    if (
      !value ||
      value.id !== event.pointerId ||
      Math.abs(event.clientY - value.start) < 24
    )
      return;
    handledDrag.current = true;
    stepPanel(event.clientY < value.start ? 1 : -1);
  };

  return (
    <section
      className="route-compare"
      data-panel={panel}
      data-expanded={expanded}
    >
      <div className="compare-grip-area">
        <button
          type="button"
          className="compare-grip"
          aria-label="경로 비교 패널"
          aria-expanded={expanded}
          aria-controls={compact ? `${contentId}-compact` : contentId}
          aria-keyshortcuts="ArrowUp ArrowDown"
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === " ")
              handledDrag.current = false;
            if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
            event.preventDefault();
            stepPanel(event.key === "ArrowUp" ? 1 : -1);
          }}
          onPointerDown={(event) => {
            if (!event.isPrimary || event.button !== 0) return;
            handledDrag.current = false;
            gesture.current = { id: event.pointerId, start: event.clientY };
            event.currentTarget.setPointerCapture(event.pointerId);
          }}
          onPointerUp={finishGesture}
          onPointerCancel={() => {
            gesture.current = null;
          }}
          onClick={() => {
            if (!handledDrag.current) stepPanel(expanded ? -1 : 1);
            handledDrag.current = false;
          }}
        >
          <span />
        </button>
        {panel === "collapsed" && routes.length > 0 && !hintSeen && (
          <div className="compare-graph-hint">
            <span>위로 올려 그래프 보기</span>
            <button type="button" aria-label="그래프 안내 닫기" onClick={dismissGraphHint}>×</button>
          </div>
        )}
      </div>
      {compact && (
        <div className="compare-map-only" id={`${contentId}-compact`}>
          <h1>경로비교</h1>
          <div
            className="compare-map-options"
            role="group"
            aria-label="지도에서 볼 경로"
          >
            {routes.map((route) => {
              const { letter } = routePresentation(routes, route.id);
              return (
                <button
                  key={route.id}
                  type="button"
                  aria-label={`${letter} 경로`}
                  aria-pressed={selected === route.id}
                  onClick={() => onSelect(route.id)}
                >
                  {letter}
                </button>
              );
            })}
            <button
              type="button"
              aria-pressed={showAll}
              onClick={onShowAllRoutes}
            >
              전체
            </button>
          </div>
        </div>
      )}
      <div
        ref={scroller}
        className="compare-scroll"
        id={contentId}
        hidden={compact}
      >
        <header className="compare-header">
          <IconBtn label="이전 화면으로" onClick={onBack}>
            <span aria-hidden="true">←</span>
          </IconBtn>
          <div className="compare-header-labels">
            <h1>경로비교</h1>
            {origin && dest && (
              <p
                className="compare-trip"
                title={origin.name + " → " + dest.name}
              >
                <span aria-hidden="true">
                  {shortPlaceName(origin.name)} → {shortPlaceName(dest.name)}
                </span>
                <span className="sr-only">
                  {origin.name}에서 {dest.name}까지
                </span>
              </p>
            )}
          </div>
        </header>
        {state?.status === "loading" && (
          <LoadingStatus className="compare-loading">
            {state.retryDestination
              ? `${state.retryDestination} 경로를 다시 확인하고 있어요…`
              : "성향에 맞춰 경로를 비교하고 있어요…"}
          </LoadingStatus>
        )}
        {state?.status === "error" && (
          <Notice
            tone="error"
            title="경로를 비교하지 못했어요"
            action={
              <div className="flex flex-wrap gap-2">
                <Button variant="light" onClick={onRetry}>
                  다시 시도
                </Button>
                <Button variant="ghost" onClick={onBack}>
                  장소 다시 선택
                </Button>
              </div>
            }
          >
            {errorMessage(state.error)}
          </Notice>
        )}
        {(!state || state.status === "idle") && (
          <Notice
            tone="info"
            title="비교 결과가 없어요"
            action={
              <Button variant="light" onClick={onRetry} disabled={!prefs}>
                다시 비교
              </Button>
            }
          >
            현재 조건으로 경로를 다시 확인해 주세요.
          </Notice>
        )}
        {data &&
          (routes.length === 0 ? (
            <Notice
              tone="info"
              title="경로를 찾지 못했어요"
              action={
                <Button variant="light" onClick={onBack}>
                  장소 다시 선택
                </Button>
              }
            >
              출발지나 목적지를 바꿔 검색해 보세요.
            </Notice>
          ) : (
            <>
              <div
                className="compare-cards"
                role="radiogroup"
                aria-label="경로 후보"
                data-single={routes.length === 1}
              >
                {routes.map((route) => {
                  const { letter } = routePresentation(routes, route.id);
                  const extra = fastest ? timeDelta(fastest, route) : null;
                  const overage = budgetOverageText(
                    fastest,
                    route,
                    data.allowed_extra_sec,
                  );
                  return (
                    <label
                      className="compare-card"
                      key={route.id}
                      style={routeColor(routes, route.id)}
                      data-selected={selected === route.id}
                    >
                      <input
                        className="compare-card-input"
                        type="radio"
                        name={`${contentId}-route`}
                        value={route.id}
                        checked={selected === route.id}
                        onChange={() => onSelect(route.id)}
                        onClick={() => {
                          if (selected === route.id) onSelect(route.id);
                        }}
                      />
                      <span className="compare-card-label">후보 {letter}</span>
                      <span className="compare-card-metrics">
                        <strong>
                          {minutesText(
                            valid(route.duration_sec)
                              ? route.duration_sec
                              : null,
                          )}
                        </strong>
                        {!rankedByPreference && (
                          <span className="compare-card-delta">
                            {extra !== null && Math.round(extra) > 0 && (
                              <>
                                <span className="sr-only">
                                  가장 짧은 예상 시간보다{" "}
                                </span>
                                +{additionalTimeText(Math.round(extra))}
                              </>
                            )}
                          </span>
                        )}
                      </span>
                      <span className="compare-card-facts">
                        <span className="compare-card-distance">
                          {distanceText(
                            valid(route.distance_m) ? route.distance_m : null,
                          )}
                        </span>
                        <span className="compare-card-toll">
                          통행료 <span>{tollText(route.toll_krw)}</span>
                        </span>
                      </span>
                      {overage && (
                        <span className="compare-card-overage">
                          {overage}
                        </span>
                      )}
                    </label>
                  );
                })}
              </div>
              {routes.length === 1 && (
                <p className="compare-summary">
                  현재 비교할 수 있는 대안 경로가 없어요.
                </p>
              )}
              {routes.length > 1 && (
                <div className="compare-mode">
                  <label>
                    <input
                      type="checkbox"
                      checked={all}
                      onChange={(event) => {
                        onShowAllChange(event.target.checked);
                        if (event.target.checked && !expanded) movePanel("expanded");
                      }}
                    />
                    전체 비교해보기
                  </label>
                </div>
              )}
              <div className="compare-chart-slot">
                <div className="compare-view-switch" role="group" aria-label="비교 항목">
                  <button type="button" aria-pressed={detailsView === "graph"}
                    onClick={() => setDetailsView("graph")}>회전·속도</button>
                  <button type="button" aria-pressed={detailsView === "road"}
                    onClick={() => setDetailsView("road")}>
                    도로·안전
                  </button>
                </div>
                {detailsView === "graph" ? (
                  <CompareChart
                    key={`${data.search_id}:${all ? "all" : selectedRoute?.id}:${expanded}`}
                    routes={routes}
                    visibleRoutes={comparisonRoutes}
                  />
                ) : (
                  <>
                    <RoadMixComparison routes={routes} visibleRoutes={comparisonRoutes} />
                    {data.mode === "REAL" && (
                      <>
                        <AccidentHotspotComparison routes={routes} visibleRoutes={comparisonRoutes} />
                        <section className="compare-live-incidents" aria-label="실시간 사고·공사">
                          <h2>실시간 사고·공사</h2>
                          {hasLiveCoverage ? comparisonRoutes.map((route) => (
                            <div key={route.id} className="compare-live-row">
                              <strong style={routeColor(routes, route.id)}>
                                후보 {routePresentation(routes, route.id).letter}
                              </strong>
                              <RouteIncidentDetails report={route.incidents} />
                            </div>
                          )) : <p className="route-incident-empty">{regionalIncidentNotice}</p>}
                        </section>
                      </>
                    )}
                  </>
                )}
              </div>
              <button
                type="button"
                className="compare-criteria-button"
                aria-haspopup="dialog"
                onClick={() => setCriteriaOpen(true)}
              >
                비교 기준 보기 <span aria-hidden="true">⌃</span>
              </button>
            </>
          ))}
      </div>
      <footer className="compare-footer" hidden={compact}>
        <Button
          className="w-full"
          disabled={!validSelection}
          onClick={onConfirm}
        >
          선택한 경로 확인
        </Button>
      </footer>
      {criteriaOpen && data && routes.length > 0 && (
        <ComparisonCriteria
          data={data}
          prefs={prefs}
          onClose={closeCriteria}
        />
      )}
    </section>
  );
}
