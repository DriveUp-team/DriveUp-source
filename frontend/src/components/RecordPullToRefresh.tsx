import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { LoadingStatus } from "./ui";

const refreshDistance = 44;
const maxDistance = 72;
const touchSlop = 6;
const hintKey = "driveup.record-refresh-hint.v1";

function shouldShowHint() {
  if (!navigator.maxTouchPoints) return false;
  try {
    return localStorage.getItem(hintKey) === null;
  } catch {
    return true;
  }
}

function atScrollTop(target: EventTarget | null): boolean {
  if ((document.scrollingElement?.scrollTop ?? 0) > 1) return false;
  for (
    let element = target instanceof Element ? target : null;
    element;
    element = element.parentElement
  ) {
    if (element.scrollTop > 1) return false;
  }
  return true;
}

/** Pulling starts at the top of the current record panel. Normal scroll stays native. */
export default function RecordPullToRefresh({
  busy,
  loadingLabel,
  onRefresh,
  children,
}: {
  busy: boolean;
  loadingLabel?: string;
  onRefresh: () => void | Promise<void>;
  children: ReactNode;
}) {
  const region = useRef<HTMLDivElement>(null);
  const inFlight = useRef(false);
  const [distance, setDistance] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [showHint, setShowHint] = useState(shouldShowHint);
  useEffect(() => {
    if (!showHint) return;
    try {
      localStorage.setItem(hintKey, "1");
    } catch {
      // A storage error should not block record refresh.
    }
  }, [showHint]);

  const refresh = useCallback(async () => {
    if (busy || inFlight.current) return;
    inFlight.current = true;
    setShowHint(false);
    setRefreshing(true);
    try {
      await onRefresh();
    } finally {
      inFlight.current = false;
      setRefreshing(false);
    }
  }, [busy, onRefresh]);

  useEffect(() => {
    const element = region.current;
    if (!element || busy) {
      setDistance(0);
      return;
    }
    let gesture: { id: number; x: number; y: number } | null = null;
    let pull = 0;

    function reset() {
      gesture = null;
      pull = 0;
      setDistance(0);
    }

    function start(event: TouchEvent) {
      reset();
      if (
        inFlight.current ||
        event.touches.length !== 1 ||
        !atScrollTop(event.target)
      )
        return;
      const touch = event.touches[0];
      gesture = { id: touch.identifier, x: touch.clientX, y: touch.clientY };
    }

    function move(event: TouchEvent) {
      if (!gesture) return;
      const touch = event.touches[0];
      if (event.touches.length !== 1 || touch.identifier !== gesture.id) {
        reset();
        return;
      }
      const down = touch.clientY - gesture.y;
      const across = Math.abs(touch.clientX - gesture.x);
      if (!pull) {
        if (down < -touchSlop || (across > touchSlop && across > down)) {
          reset();
          return;
        }
        if (down < touchSlop) return;
        if (!atScrollTop(event.target)) {
          reset();
          return;
        }
      }
      if (!event.cancelable) {
        reset();
        return;
      }
      event.preventDefault();
      pull = Math.max(0, Math.min(maxDistance, down / 2));
      setDistance(pull);
    }

    function end(event: TouchEvent) {
      const shouldRefresh =
        gesture?.id === event.changedTouches[0]?.identifier &&
        !event.touches.length &&
        pull >= refreshDistance;
      reset();
      if (shouldRefresh) void refresh();
    }

    element.addEventListener("touchstart", start, { passive: true });
    element.addEventListener("touchmove", move, { passive: false });
    element.addEventListener("touchend", end);
    element.addEventListener("touchcancel", reset);
    return () => {
      element.removeEventListener("touchstart", start);
      element.removeEventListener("touchmove", move);
      element.removeEventListener("touchend", end);
      element.removeEventListener("touchcancel", reset);
    };
  }, [busy, refresh]);

  const height = refreshing ? refreshDistance : distance;
  const state = refreshing
    ? "refreshing"
    : distance >= refreshDistance
      ? "armed"
      : distance
        ? "pulling"
        : "idle";
  return (
    <div
      ref={region}
      className="record-pull-refresh min-h-12 [overflow-anchor:none]"
      data-pull-state={state}
    >
      <button
        type="button"
        data-action="quiet"
        className="action-label sr-only focus:not-sr-only focus:my-1 focus:min-h-11 focus:rounded-pill focus:bg-mist focus:px-4"
        disabled={busy || refreshing}
        onClick={() => void refresh()}
      >
        새로고침
      </button>
      <div
        aria-hidden
        className="pointer-events-none relative overflow-hidden"
        style={{ height }}
      >
        <span className="absolute bottom-1.5 left-1/2 grid size-8 -translate-x-1/2 place-items-center rounded-full border border-line bg-panel shadow-sm">
          <span
            className={`size-4 rounded-full border-2 border-route/25 border-t-route ${refreshing ? "motion-safe:animate-spin" : ""}`}
            style={refreshing ? undefined : { rotate: `${distance * 5}deg` }}
          />
        </span>
      </div>
      {refreshing && (
        <span className="sr-only" role="status">
          기록을 새로 불러오는 중…
        </span>
      )}
      {loadingLabel && !refreshing && (
        <LoadingStatus>
          {loadingLabel}
        </LoadingStatus>
      )}
      {showHint && (
        <p className="py-2 text-center text-xs text-muted">
          아래로 당겨 새로고침
        </p>
      )}
      {children}
    </div>
  );
}
