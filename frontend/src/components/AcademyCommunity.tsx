import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { useDriveUpApi } from "../api/ApiContext";
import { getBrowserOrigin } from "../lib/browserLocation";
import { isNativeApp, nativeRequest } from "../lib/native";
import { getNativeOrigin } from "../lib/nativeLocation";
import { distanceM } from "../map/vehicleMotion";
import type { LatLng } from "../types/driveUp";
import {
  academies,
  academyPlaceQuery,
  academyProvinces,
  academyRegions,
  anseong,
  courseLabels,
  feePeriod,
  includesRegion,
  matchAcademyPlace,
  matchesRegion,
  nationwide,
  regionLabel,
  type Academy,
  type AcademyCourse,
  type AcademyRegion,
} from "./academyDirectory";
import { useBackLayer } from "../navigation/useScreenBack";
import AppDialog from "./AppDialog";
import AppIcon from "./AppIcon";
import AcademySelect from "./AcademySelect";
import { LoadingStatus } from "./ui";
import type { AcademyMapFocus, AcademyPin } from "./AcademyMap";
import NativeMap from "./NativeMap";
import "./academy-community.css";

const AcademyMap = lazy(() => import("./AcademyMap"));
const courses = Object.keys(courseLabels) as AcademyCourse[];
const radiusMetres = 20000;
const noRoutes: [] = [];
const won = new Intl.NumberFormat("ko-KR");
function feeLabel(amount: number | null) {
  return amount === null ? "미공시" : won.format(amount) + "원";
}
const provinceOptions = [
  { value: "", label: "모든 시·도" },
  ...academyProvinces.map(({ code, name }) => ({ value: code, label: name })),
];

function RegionPicker({
  selected,
  onSelect,
  onNearby,
  onClose,
}: {
  selected: AcademyRegion | null;
  onSelect: (region: AcademyRegion) => void;
  onNearby: () => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [province, setProvince] = useState("");
  const [provinceOpen, setProvinceOpen] = useState(false);
  useBackLayer(provinceOpen ? () => setProvinceOpen(false) : onClose);
  const results = academyRegions.filter(
    (region) =>
      (region.code === nationwide.code ||
        !province ||
        includesRegion(province, region.code)) &&
      matchesRegion(region, query),
  );

  return (
    <AppDialog title="학원 비교 지역" onCancel={onClose}>
      <div className="academy-region-picker">
        <label className="academy-region-search">
          <AppIcon name="search" size={18} />
          <input
            type="search"
            aria-label="시·군·구 검색"
            placeholder="예: 평택시, 가평군, 서울 강서구"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape" && !event.nativeEvent.isComposing) {
                event.preventDefault();
                onClose();
              }
            }}
          />
        </label>
        <div className="academy-province-filter">
          <span>시·도</span>
          <AcademySelect
            label="시·도"
            value={province}
            options={provinceOptions}
            open={provinceOpen}
            onOpenChange={setProvinceOpen}
            onChange={setProvince}
          />
        </div>
        <button
          type="button"
          className="academy-nearby-button"
          aria-pressed={selected === null}
          onClick={onNearby}
        >
          <AppIcon name="locate" size={17} />내 주변 20km
        </button>
        <ul className="academy-region-results" aria-label="지역 검색 결과">
          {results.map((region) => (
            <li key={region.code}>
              <button
                type="button"
                aria-pressed={region.code === selected?.code}
                onClick={() => onSelect(region)}
              >
                <span>
                  {region.name}
                  {region.code.endsWith("000") ? " 전체" : ""}
                </span>
                {region.code === selected?.code && (
                  <span aria-hidden="true">✓</span>
                )}
              </button>
            </li>
          ))}
        </ul>
        {!results.length && (
          <p className="academy-region-empty" role="status">
            일치하는 지역이 없어요.
          </p>
        )}
        <button
          type="button"
          className="academy-region-close"
          onClick={onClose}
        >
          닫기
        </button>
      </div>
    </AppDialog>
  );
}

export default function AcademyCommunity({
  active = true,
}: {
  active?: boolean;
}) {
  const api = useDriveUpApi();
  const [course, setCourse] = useState<AcademyCourse>("auto2");
  const [origin, setOrigin] = useState<LatLng | null>(null);
  const [location, setLocation] = useState<LatLng | null>(null);
  const [focus, setFocus] = useState<AcademyMapFocus | null>(null);
  const academyRequest = useRef<AbortController | null>(null);
  const [lookup, setLookup] = useState<"loading" | "unavailable" | null>(null);
  const [resolvedLocations, setResolvedLocations] = useState<
    Record<string, LatLng>
  >({});
  const focusSequence = useRef(0);
  const [order, setOrder] = useState<"fee" | "distance">("fee");
  const [sortOpen, setSortOpen] = useState(false);
  const [locating, setLocating] = useState(false);
  const [locationNotice, setLocationNotice] = useState("");
  const [copyNotice, setCopyNotice] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [region, setRegion] = useState<AcademyRegion>(nationwide);
  const [pickerOpen, setPickerOpen] = useState(false);
  const viewport = useRef<HTMLDivElement>(null);
  const [calloutsVisible, setCalloutsVisible] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const listControls = useRef<HTMLDivElement>(null);
  const mapWindow = useRef<HTMLDivElement>(null);
  const previousScroll = useRef(0);
  const hiddenMapHeight = useRef(0);
  const request = useRef<AbortController | null>(null);
  const native = isNativeApp();

  useEffect(() => () => request.current?.abort(), []);
  // On entry, only use an already-granted permission. The locate button handles consent.
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    const { signal } = controller;
    void (async () => {
      try {
        const status = native
          ? await nativeRequest("location.status", {}, signal)
          : await navigator.permissions.query({ name: "geolocation" });
        if (
          signal.aborted ||
          request.current ||
          !status ||
          typeof status !== "object"
        )
          return;
        const permitted = native
          ? "precise_permission" in status && status.precise_permission === true
          : "state" in status && status.state === "granted";
        if (!permitted) return;
        request.current = controller;
        const { latitude, longitude } = await (
          native ? getNativeOrigin : getBrowserOrigin
        )(signal, () => Promise.resolve(false));
        if (!signal.aborted) setLocation({ latitude, longitude });
      } catch {
        // The academy map is also available without location.
      } finally {
        if (request.current === controller) request.current = null;
      }
    })();
    return () => controller.abort();
  }, [active, native]);
  useBackLayer(active && sortOpen ? () => setSortOpen(false) : null);

  // Scroll a single list over a stable map surface so gestures never reset the camera.
  function setHiddenMapHeight(height: number) {
    hiddenMapHeight.current = height;
    viewport.current?.style.setProperty("--academy-hidden-map", height + "px");
    if (mapWindow.current)
      mapWindow.current.inert = height >= mapWindow.current.offsetHeight;
  }

  function syncMapToScroll() {
    const scroller = list.current;
    const map = mapWindow.current;
    if (!scroller || !map || !map.offsetHeight) return;
    const top = Math.max(0, scroller.scrollTop);
    const delta = top - previousScroll.current;
    previousScroll.current = top;
    setHiddenMapHeight(
      Math.max(
        0,
        Math.min(map.offsetHeight, top, hiddenMapHeight.current + delta),
      ),
    );
  }

  function revealMap(resetList = false) {
    const scroller = list.current;
    if (!scroller) return;
    scroller.scrollTop = resetList
      ? 0
      : Math.max(0, scroller.scrollTop - hiddenMapHeight.current);
    previousScroll.current = scroller.scrollTop;
    setHiddenMapHeight(0);
  }

  useEffect(() => {
    if (!active || !viewport.current) return;
    const frame = viewport.current;
    const controls = listControls.current;
    const observer = new ResizeObserver(() => {
      syncMapToScroll();
      frame.style.setProperty("--academy-controls-height", `${controls?.offsetHeight ?? 0}px`);
    });
    observer.observe(frame);
    if (controls) observer.observe(controls);
    return () => observer.disconnect();
  }, [active]);

  function showRegion(next: AcademyRegion) {
    clearSchoolLookup();
    request.current?.abort();
    request.current = null;
    setOrigin(null);
    setFocus(null);
    setOrder("fee");
    setSortOpen(false);
    setLocating(false);
    setLocationNotice("");
    setSelected(null);
    setExpanded(null);
    setCopyNotice("");
    setRegion(next);
    revealMap(true);
    setPickerOpen(false);
  }

  async function findLocation(nearby: boolean) {
    setPickerOpen(false);
    if (locating) return;
    if (nearby) clearSchoolLookup();
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setLocating(true);
    setLocationNotice("");
    try {
      const point = await (native ? getNativeOrigin : getBrowserOrigin)(
        controller.signal,
      );
      if (!controller.signal.aborted) {
        const position = {
          latitude: point.latitude,
          longitude: point.longitude,
        };
        setLocation(position);
        if (nearby) {
          setOrigin(position);
          revealMap(true);
          setFocus(null);
          setSelected(null);
          setExpanded(null);
          setCopyNotice("");
        } else setFocus({ point: position, sequence: ++focusSequence.current });
      }
    } catch {
      if (!controller.signal.aborted)
        setLocationNotice(
          "현재 위치를 확인하지 못했어요. 위치 권한을 확인하거나 지역을 선택해 주세요.",
        );
    } finally {
      if (request.current === controller && !controller.signal.aborted) {
        request.current = null;
        setLocating(false);
      }
    }
  }

  async function copy(value: string, label: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopyNotice(`${label}를 복사했어요.`);
    } catch {
      setCopyNotice(
        "자동 복사를 사용할 수 없어요. 번호나 주소를 길게 눌러 복사해 주세요.",
      );
    }
  }

  function toggleMapPin(id: string) {
    setSelected((current) => (current === id ? null : id));
  }

  function clearSchoolLookup() {
    academyRequest.current?.abort();
    academyRequest.current = null;
    setLookup(null);
  }

  useEffect(() => {
    if (!active) setLookup(null);
    return () => academyRequest.current?.abort();
  }, [active]);

  function focusSchool(id: string, point: LatLng) {
    setSelected(id);
    revealMap();
    setFocus({ point, sequence: ++focusSequence.current });
  }

  async function toggleSchool(school: Academy) {
    const { id } = school;
    const next = expanded === id ? null : id;
    const point = school.location ?? resolvedLocations[id];
    setExpanded(next);
    setCopyNotice("");
    clearSchoolLookup();
    if (point) {
      focusSchool(id, point);
      return;
    }
    setSelected(null);
    if (!next) return;
    const controller = new AbortController();
    academyRequest.current = controller;
    setLookup("loading");
    try {
      const places = await api.searchPlaces(academyPlaceQuery(school), {
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      const matched = matchAcademyPlace(school, places);
      if (matched) {
        setResolvedLocations((prior) => ({ ...prior, [id]: matched }));
        focusSchool(id, matched);
      }
      setLookup(matched ? null : "unavailable");
    } catch {
      if (!controller.signal.aborted) setLookup("unavailable");
    } finally {
      if (academyRequest.current === controller) academyRequest.current = null;
    }
  }

  const matches = useMemo(
    () =>
      academies.flatMap<{ academy: Academy; distance: number | null }>(
        (academy) => {
          if (!origin) {
            return includesRegion(region.code, academy.region)
              ? [{ academy, distance: null }]
              : [];
          }
          const point = academy.location ?? resolvedLocations[academy.id];
          if (!point) return [];
          const distance = distanceM(origin, point);
          return distance <= radiusMetres ? [{ academy, distance }] : [];
        },
      ),
    [origin, region.code, resolvedLocations],
  );
  const pins = useMemo(
    () =>
      matches.flatMap(({ academy }): AcademyPin[] => {
        const point = academy.location ?? resolvedLocations[academy.id];
        return point
          ? [
              {
                id: academy.id,
                name: academy.name,
                location: point,
                feeLabel: feeLabel(academy.fees[course]),
              },
            ]
          : [];
      }),
    [course, resolvedLocations, matches],
  );
  const rows = [...matches].sort((a, b) => {
    if (order === "distance" && a.distance !== null && b.distance !== null) {
      return (
        a.distance - b.distance ||
        a.academy.name.localeCompare(b.academy.name, "ko")
      );
    }
    return (
      (a.academy.fees[course] ?? Number.MAX_SAFE_INTEGER) -
        (b.academy.fees[course] ?? Number.MAX_SAFE_INTEGER) ||
      a.academy.name.localeCompare(b.academy.name, "ko")
    );
  });
  const showMap = Boolean(location || origin || pins.length);
  const selectedSchool = pins.find(({ id }) => id === selected);
  const locate = (
    <button
      type="button"
      className="academy-map-locate"
      data-native-map-overlay
      aria-label="지도에서 내 위치 보기"
      disabled={locating}
      onClick={() => void findLocation(false)}
    >
      <AppIcon name="locate" size={20} />
    </button>
  );
  return (
    <section
      className={`secondary-screen academy-community${native ? " academy-native" : ""}`}
      aria-label="운전학원 비교"
    >
      <header className="academy-header" data-native-map-overlay>
        <button
          className="academy-region"
          type="button"
          aria-haspopup="dialog"
          aria-expanded={pickerOpen}
          aria-label={`학원 비교 지역 · ${origin || locating ? "내 주변 20km" : regionLabel(region)}`}
          onClick={() => setPickerOpen(true)}
        >
          <AppIcon name="locate" size={16} />
          <span>
            {origin || locating ? "내 주변 20km" : regionLabel(region)}
          </span>
        </button>
        <AcademySelect
          alignEnd
          label="학원 정렬"
          value={order}
          options={
            [
              { value: "fee", label: "수강료 낮은 순" },
              {
                value: "distance",
                label: "가까운 순",
                disabled: !origin,
                hint: origin ? undefined : "내 주변 20km 선택 시 사용 가능",
              },
            ] as const
          }
          open={sortOpen}
          onOpenChange={setSortOpen}
          onChange={setOrder}
        />
      </header>
      <div
        className="academy-viewport"
        ref={viewport}
        data-has-map={showMap || undefined}
      >
        {showMap && (
          <div
            ref={mapWindow}
            className="academy-map"
            role="group"
            data-callouts={calloutsVisible}
            aria-label={
              origin ? "내 주변 학원 위치" : regionLabel(region) + " 학원 위치"
            }
          >
            {native ? (
              active && (
                <NativeMap
                  origin={null}
                  destination={null}
                  routes={noRoutes}
                  selectedRouteId={null}
                  academies={{
                    pins,
                    origin,
                    location,
                    focus,
                    selected,
                    onSelect: toggleMapPin,
                    onCalloutsChange: setCalloutsVisible,
                  }}
                />
              )
            ) : (
              <Suspense
                fallback={
                  <LoadingStatus className="academy-map-status">
                    지도를 불러오는 중…
                  </LoadingStatus>
                }
              >
                <AcademyMap
                  pins={pins}
                  origin={origin}
                  location={location}
                  focus={focus}
                  selected={selected}
                  onSelect={toggleMapPin}
                  onCalloutsChange={setCalloutsVisible}
                />
              </Suspense>
            )}
            {locate}
            {selectedSchool && (
              <p
                className={calloutsVisible ? "sr-only" : "academy-map-school"}
                data-academy-selection
                aria-live="polite"
              >
                {selectedSchool.name} <strong>{selectedSchool.feeLabel}</strong>
              </p>
            )}
          </div>
        )}
        {active && pickerOpen && (
          <RegionPicker
            selected={origin ? null : region}
            onSelect={showRegion}
            onNearby={() => void findLocation(true)}
            onClose={() => setPickerOpen(false)}
          />
        )}
        {native && showMap && (
          <div
            className="academy-list-touch-area"
            data-native-map-overlay
            aria-hidden="true"
          />
        )}
        <div
          className="academy-sheet"
          ref={list}
          onScroll={syncMapToScroll}
          aria-label="운전학원 목록"
          role="region"
          tabIndex={0}
        >
          <div className="academy-sheet-body">
            <div className="academy-list-controls" ref={listControls}>
              <div className="academy-results-head">
                <h2>학원 {rows.length}곳</h2>
              </div>
              <div className="academy-courses" role="group" aria-label="면허 과정">
                {courses.map((key) => (
                  <button
                    type="button"
                    key={key}
                    aria-pressed={course === key}
                    onClick={() => setCourse(key)}
                  >
                    {courseLabels[key]}
                  </button>
                ))}
              </div>
            </div>
            {locating ? (
              <LoadingStatus>내 주변 학원을 찾기 위해 위치를 확인하고 있어요.</LoadingStatus>
            ) : (
              <p className="academy-location-notice" role="status">{locationNotice}</p>
            )}
            {origin && (
              <p className="academy-nearby-note">
                전국 공시 학원 중 위치가 확인된 곳을 직선거리로 찾았어요.
              </p>
            )}
            {!origin && pins.length < rows.length && (
              <p className="academy-nearby-note">
                학원 {rows.length - pins.length}곳은 주소만 확인할 수 있어요.
              </p>
            )}
            {rows.length === 0 ? (
              <div className="academy-empty">
                <strong>
                  {origin
                    ? "반경 20km 안에 거리 확인이 가능한 학원이 없어요."
                    : `${region.name} 공시에 등록된 학원이 없어요.`}
                </strong>
                <button type="button" onClick={() => setPickerOpen(true)}>
                  다른 지역 찾기
                </button>
              </div>
            ) : (
              <ul className="academy-cards">
                {rows.map(({ academy, distance }) => (
                  <li key={academy.id}>
                    <button
                      type="button"
                      className="academy-row"
                      aria-expanded={expanded === academy.id}
                      aria-controls={`academy-info-${academy.id}`}
                      onClick={() => void toggleSchool(academy)}
                    >
                      <span className="academy-school-name">
                        {academy.name}
                        <span className="sr-only">자동차운전전문학원</span>
                      </span>
                      <strong className="academy-fee">
                        {academy.fees[course] === null ? (
                          <small className="academy-fee-unavailable">
                            수강료 미공시
                          </small>
                        ) : (
                          <>
                            {won.format(academy.fees[course])}
                            <small>원</small>
                          </>
                        )}
                      </strong>
                      <span className="academy-address">
                        {!origin && region.code === anseong.code
                          ? academy.address
                              .replace(/^(?:경기(?:도)? )?안성시 /, "")
                              .split(",")[0]
                          : academy.address}
                        {distance !== null &&
                          ` · 직선 ${(distance / 1000).toFixed(1)}km`}
                      </span>
                      <span className="academy-chevron" aria-hidden="true" />
                    </button>
                    <div
                      id={`academy-info-${academy.id}`}
                      className="academy-contact"
                      hidden={expanded !== academy.id}
                    >
                      <span>학원 대표번호</span>
                      {!academy.contact || native ? (
                        <strong>{academy.contact || "공시 없음"}</strong>
                      ) : (
                        <a href={`tel:${academy.contact}`}>{academy.contact}</a>
                      )}
                      {academy.contact && (
                        <button
                          type="button"
                          aria-label={`${academy.name} 전화번호 복사`}
                          onClick={() => void copy(academy.contact, "전화번호")}
                        >
                          번호 복사
                        </button>
                      )}
                    </div>
                    {expanded === academy.id &&
                      !academy.location &&
                      !resolvedLocations[academy.id] && (
                        <div className="academy-contact academy-unmapped">
                          <span role="status">
                            {lookup === "loading"
                              ? "학원 위치 확인 중…"
                              : "지도 위치 미확인"}
                          </span>
                          <button
                            type="button"
                            onClick={() => void copy(academy.address, "주소")}
                          >
                            주소 복사
                          </button>
                        </div>
                      )}
                  </li>
                ))}
              </ul>
            )}
            <p className="academy-copy-notice" role="status">
              {copyNotice}
            </p>
            <p className="academy-footnote">
              {feePeriod} 수강료 · 추가 비용은 학원에 확인해 주세요.
            </p>
          </div>
        </div>
      </div>
    </section>
  );
}
