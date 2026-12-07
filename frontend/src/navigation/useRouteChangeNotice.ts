import { useEffect, useRef, useState } from "react";

// Compare two confirmed remaining estimates from the same trip, never the original full-trip ETA.
export function useRouteChangeNotice(trip: string | undefined, version: number | undefined, confirmed: boolean, seconds: number | null) {
  const last = useRef<{ trip: string; version: number; remaining: number | null } | null>(null);
  const [notice, setNotice] = useState<{ trip: string; version: number; text: string } | null>(null);
  useEffect(() => {
    if (!trip || version == null || !confirmed) return;
    const previous = last.current;
    if (previous?.trip === trip && version > previous.version) {
      const difference = seconds != null && previous.remaining != null ? seconds - previous.remaining : 0;
      const minutes = Math.round(Math.abs(difference) / 60);
      const delta = Math.abs(difference) >= 120 ? ` · 약 ${minutes}분 ${difference > 0 ? "더 걸려요" : "줄었어요"}` : "";
      setNotice({ trip, version, text: "경로가 바뀌었어요" + delta });
    }
    last.current = { trip, version, remaining: seconds };
  }, [trip, version, confirmed, seconds]);
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 7500);
    return () => window.clearTimeout(timer);
  }, [notice]);
  return confirmed && notice && notice.trip === trip && notice.version === version ? notice.text : null;
}
