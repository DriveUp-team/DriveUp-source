import { useEffect, useRef, useState } from "react";
import { nativeRequest } from "../lib/native";
import type { MapViewProps, ReplayMapFollow } from "../map/types";
import { nativeRoutePayload } from "../map/nativeRoutes";
import MapTrafficLegend from "./MapTrafficLegend";
import { nativeMapOverlays } from "../map/nativeMapLayout";
import { nativeMapSdkFailure } from "../map/nativeMapStatus";
import type { LatLng } from "../types/driveUp";
import type { AcademyMapFocus, AcademyPin } from "./AcademyMap";
import { LoadingStatus } from "./ui";

const backdropOwners = new Set<string>();
export type NativeAcademies = {
  pins: readonly AcademyPin[];
  origin: LatLng | null;
  location: LatLng | null;
  focus: AcademyMapFocus | null;
  selected: string | null;
  onSelect: (id: string) => void;
  onCalloutsChange: (visible: boolean) => void;
};

/** Native SDK surface aligned with this reserved DOM rectangle. No mock route geometry. */
export default function NativeMap(
  props: MapViewProps & { follow?: ReplayMapFollow; navigation?: boolean; academies?: NativeAcademies },
) {
  const ref = useRef<HTMLDivElement>(null);
  const ownerRef = useRef(props.nativeOwner ?? crypto.randomUUID());
  const revision = useRef(0);
  const visibleRef = useRef(false);
  const latestProps = useRef(props);
  latestProps.current = props;
  const lastSent = useRef("");
  const mounted = useRef(false);
  const routeRequest = useRef(0);
  const sendRoutes = useRef<(force?: boolean) => void>(() => {});
  const [failed, setFailed] = useState(false);
  const [sdkFailed, setSdkFailed] = useState(false);
  const [academyReady, setAcademyReady] = useState(false);
  const acknowledged = useRef({ revision: 0, routeId: null as string | null });
  const followSequence = useRef(0);
  const sendFollow = useRef<() => void>(() => {});
  const hasFollow = Boolean(props.follow);
  useEffect(() => {
    const owner = ownerRef.current;
    const academy = Boolean(latestProps.current.academies);
    mounted.current = true;
    const backdrop =
      academy ||
      !!ref.current?.closest(".native-home") ||
      Boolean(latestProps.current.follow) ||
      Boolean(latestProps.current.navigation) ||
      Boolean(latestProps.current.comparison);
    if (backdrop) {
      backdropOwners.add(owner);
      document.documentElement.classList.add("native-map-backdrop");
    }
    const overlayRoot =
      (academy ? ref.current?.closest(".screen-community, .screen-landing") ?? ref.current?.closest(".app-shell") : null) ??
      ref.current?.closest("[data-native-guidance]") ??
      ref.current?.closest(".screen-compare, .screen-confirm") ??
      ref.current?.closest(".native-home")?.closest(".screen-enter") ??
      ref.current?.closest(".native-home") ??
      null;
    let disposed = false,
      timer = 0,
      last = "",
      layoutRequest = 0;
    const measure = () => {
      cancelAnimationFrame(timer);
      timer = requestAnimationFrame(() => {
        if (disposed || !ref.current) return;
        const r = ref.current.getBoundingClientRect();
        const x = Math.max(0, r.left),
          y = Math.max(0, r.top);
        const width = Math.min(r.right, innerWidth) - x,
          height = Math.min(r.bottom, innerHeight) - y;
        const visible =
          width > 0 && height >= 60 && ref.current.getClientRects().length > 0;
        const blocked = nativeMapOverlays(overlayRoot, innerWidth, innerHeight);
        const sheet = overlayRoot?.matches(".screen-compare") &&
          window.matchMedia("(max-width: 1023px)").matches
          ? overlayRoot.querySelector(":scope > aside")
          : null;
        overlayRoot
          ?.querySelectorAll("[data-native-map-overlay]")
          .forEach((element) => ro.observe(element));
        const payload = {
          owner,
          visible,
          x,
          y,
          width,
          height,
          backdrop,
          ...(academy ? { academy: true } : {}),
          ...(latestProps.current.comparison ? { comparison: true } : {}),
          ...(sheet && visible ? {
            comparisonPaddingBottom: Math.max(0, Math.min(height - 64, y + height - sheet.getBoundingClientRect().top)),
          } : {}),
          navigation: Boolean(
            latestProps.current.navigation ?? latestProps.current.follow,
          ),
          night: Boolean(
            latestProps.current.navigation && latestProps.current.night,
          ),
          ...(backdrop ? { blocked } : {}),
        };
        const key = JSON.stringify(payload);
        if (key === last) return;
        last = key;
        const request = ++layoutRequest;
        if (!payload.visible) {
          visibleRef.current = false;
          routeRequest.current++;
        }
        void nativeRequest("map.layout", payload)
          .then(() => {
            if (!disposed && request === layoutRequest) {
              const wasVisible = visibleRef.current;
              visibleRef.current = payload.visible;
              if (payload.visible) sendRoutes.current(!wasVisible);
            }
          })
          .catch(() => {
            if (!disposed && request === layoutRequest) {
              last = "";
              visibleRef.current = false;
              routeRequest.current++;
              setFailed(true);
            }
          });
      });
    };
    const ro = new ResizeObserver(measure);
    if (ref.current) ro.observe(ref.current);
    if (overlayRoot) ro.observe(overlayRoot);
    const mutations = new MutationObserver(measure);
    if (overlayRoot)
      mutations.observe(overlayRoot, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["class", "style", "hidden", "open", "data-night"],
      });
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    const settle = setTimeout(measure, 400);
    measure();
    return () => {
      if (backdrop) {
        backdropOwners.delete(owner);
        if (!backdropOwners.size)
          document.documentElement.classList.remove("native-map-backdrop");
      }
      disposed = true;
      mounted.current = false;
      routeRequest.current++;
      visibleRef.current = false;
      cancelAnimationFrame(timer);
      clearTimeout(settle);
      ro.disconnect();
      mutations.disconnect();
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
      void nativeRequest("map.layout", { owner, visible: false }).catch(
        () => {},
      );
    };
  }, []);
  useEffect(() => {
    let disposed = false;
    let request: AbortController | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      if (
        disposed ||
        request ||
        document.hidden ||
        !mounted.current ||
        !visibleRef.current
      )
        return;
      const ack = acknowledged.current;
      if (!ack.revision) return;
      const controller = new AbortController();
      request = controller;
      try {
        const value = await nativeRequest("map.status", {}, controller.signal);
        if (
          disposed ||
          controller.signal.aborted ||
          document.hidden ||
          !mounted.current ||
          !visibleRef.current ||
          ack !== acknowledged.current
        )
          return;
        const failure = nativeMapSdkFailure(
          value,
          ownerRef.current,
          ack.revision,
        );
        if (failure !== null) setSdkFailed(failure);
      } catch {
        // Optional diagnostics may be unavailable on an older or release APK.
      } finally {
        if (request === controller) request = null;
      }
    };
    const tick = () => {
      void poll();
      timer = setTimeout(tick, 1500);
    };
    const resume = () => {
      request?.abort();
      request = null;
      if (!document.hidden) void poll();
    };
    tick();
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("driveup-native-resume", resume);
    return () => {
      disposed = true;
      clearTimeout(timer);
      request?.abort();
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("driveup-native-resume", resume);
    };
  }, []);
  useEffect(() => {
    let disposed = false,
      busy = false,
      last = "";
    const send = () => {
      const props = latestProps.current;
      const follow = props.follow;
      const ack = acknowledged.current;
      if (
        disposed ||
        busy ||
        !visibleRef.current ||
        document.hidden ||
        !follow ||
        !ack.revision ||
        ack.routeId !== props.selectedRouteId
      )
        return;
      const payload = {
        owner: ownerRef.current,
        routeId: ack.routeId,
        routeRevision: ack.revision,
        position: { latitude: follow.latitude, longitude: follow.longitude },
        heading: follow.heading,
        zoom: follow.zoom,
        headingUp: follow.headingUp,
        progress: follow.progress,
      };
      const signature = JSON.stringify(payload);
      if (signature === last) return;
      busy = true;
      void nativeRequest("map.follow", {
        ...payload,
        sequence: ++followSequence.current,
      })
        .then(() => {
          if (
            !disposed &&
            mounted.current &&
            visibleRef.current &&
            ack === acknowledged.current
          ) {
            last = signature;
            setFailed(false);
          }
        })
        .catch(() => {
          if (!disposed && mounted.current && ack === acknowledged.current)
            setFailed(true);
        })
        .finally(() => {
          busy = false;
        });
    };
    const resume = () => {
      last = "";
      send();
    };
    sendFollow.current = send;
    window.addEventListener("driveup-native-resume", resume);
    return () => {
      disposed = true;
      window.removeEventListener("driveup-native-resume", resume);
    };
  }, []);
  useEffect(() => {
    // Member LIVE guidance follows GPS natively; poll only for a JS-driven camera target.
    if (!hasFollow) return;
    const timer = setInterval(sendFollow.current, 100);
    return () => clearInterval(timer);
  }, [hasFollow]);
  useEffect(() => {
    sendRoutes.current = (force = false) => {
      if (!mounted.current || !visibleRef.current) return;
      try {
        const academy = latestProps.current.academies;
        if (academy) {
          const payload = {
            owner: ownerRef.current,
            pins: academy.pins.map(({ id, location, name, feeLabel }) => ({
              id, point: location, name, feeLabel,
            })),
            origin: academy.origin,
            location: academy.location,
            focus: academy.focus,
            selected: academy.selected,
          };
          const signature = JSON.stringify(payload);
          if (!force && signature === lastSent.current) return;
          lastSent.current = signature;
          const request = ++routeRequest.current;
          void nativeRequest("map.academies", payload).then((value) => {
            if (!mounted.current || request !== routeRequest.current) return;
            const accepted = value && typeof value === "object" && "accepted" in value && value.accepted === true;
            setFailed(!accepted);
          }).catch(() => {
            if (mounted.current && request === routeRequest.current) setFailed(true);
          });
          return;
        }
        const payload = nativeRoutePayload(
          latestProps.current,
          ownerRef.current,
          ++revision.current,
        );
        const signature = JSON.stringify({ ...payload, revision: 0 });
        if (!force && signature === lastSent.current) return;
        acknowledged.current = { revision: 0, routeId: null };
        lastSent.current = signature;
        const request = ++routeRequest.current;
        const current = () =>
          mounted.current &&
          visibleRef.current &&
          request === routeRequest.current;
        void nativeRequest("map.routes", payload)
          .then((value) => {
            if (!current()) return;
            if (
              !value ||
              typeof value !== "object" ||
              !("accepted" in value) ||
              value.accepted !== true
            )
              throw Error("지도 경로 전달을 확인하지 못했어요.");
            acknowledged.current = {
              revision: payload.revision,
              routeId: payload.selectedRouteId ?? null,
            };
            setFailed(false);
          })
          .catch(() => {
            if (!current()) return;
            lastSent.current = "";
            setFailed(true);
          });
      } catch {
        routeRequest.current++;
        lastSent.current = "";
        setFailed(true);
      }
    };
    sendRoutes.current(props.nativeVersion !== undefined);
  }, [
    props.origin,
    props.homeLocation,
    props.focusDestination,
    props.destination,
    props.routes,
    props.source,
    props.fastestRouteId,
    props.recommendedRouteId,
    props.selectedRouteId,
    props.nativeVersion,
    props.navigation,
    props.comparison,
    props.onlySelectedRoute,
    props.showAllRoutes,
    props.showAccidentHotspots,
    props.onSelectRoute,
    props.academies,
  ]);
  useEffect(() => {
    const select = (event: Event) => {
      const detail = (event as CustomEvent).detail;
      const current = latestProps.current;
      if (
        detail?.owner === ownerRef.current &&
        detail.revision === acknowledged.current.revision &&
        current.routes.some((route) => route.id === detail.routeId)
      ) {
        current.onSelectRoute?.(detail.routeId);
      }
    };
    window.addEventListener("driveup-map-route-select", select);
    return () => window.removeEventListener("driveup-map-route-select", select);
  }, []);
  useEffect(() => {
    if (!props.academies) return;
    const select = (event: Event) => {
      const detail = (event as CustomEvent).detail;
      const current = latestProps.current.academies;
      if (detail?.owner === ownerRef.current && current?.pins.some(({ id }) => id === detail.id))
        current.onSelect(detail.id);
    };
    const status = (event: Event) => {
      const detail = (event as CustomEvent).detail;
      if (detail?.owner !== ownerRef.current) return;
      setSdkFailed(detail.failed === true);
      setAcademyReady(detail.failed === false);
    };
    window.addEventListener("driveup-map-academy-select", select);
    const callouts = (event: Event) => {
      const detail = (event as CustomEvent).detail;
      if (detail?.owner === ownerRef.current && typeof detail.visible === "boolean")
        latestProps.current.academies?.onCalloutsChange(detail.visible);
    };
    window.addEventListener("driveup-academy-callouts", callouts);
    window.addEventListener("driveup-map-academy-status", status);
    return () => {
      window.removeEventListener("driveup-map-academy-select", select);
      window.removeEventListener("driveup-academy-callouts", callouts);
      window.removeEventListener("driveup-map-academy-status", status);
    };
  }, [Boolean(props.academies)]);
  return (
    <div
      ref={ref}
      className="native-map-slot relative"
      data-native-follow={Boolean(props.follow)}
    >
      {props.academies && !academyReady && !failed && !sdkFailed && (
        <LoadingStatus className="academy-map-status">지도를 불러오는 중…</LoadingStatus>
      )}
      {!failed &&
        !sdkFailed &&
        !props.navigation &&
        !props.showAllRoutes &&
        props.source === "REAL" &&
        props.routes.some(
          (route) =>
            route.id === props.selectedRouteId &&
            route.traffic_segments !== undefined,
        ) && <MapTrafficLegend />}
      {(failed || sdkFailed) && (
        <p className="native-map-error" role="alert">
          {sdkFailed
            ? "지도를 불러오지 못했어요. 인터넷 연결과 앱의 지도 설정을 확인한 뒤 화면을 다시 열어 주세요."
            : "지도 영역을 연결하지 못했어요. 화면을 다시 열어 주세요."}
        </p>
      )}
    </div>
  );
}
