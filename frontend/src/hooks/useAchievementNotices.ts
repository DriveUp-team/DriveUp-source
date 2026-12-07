import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useDriveUpApi } from "../api/ApiContext";
import { LatestRequest } from "../lib/latestRequest";

export const growthSavedEvent = "driveup-growth-saved";

export function useAchievementNotices(enabled: boolean, inRecords: boolean) {
  const { getGrowth, navigation } = useDriveUpApi();
  const latest = useRef(new LatestRequest());
  const earned = useRef<Set<string> | null>(null);
  const [queue, setQueue] = useState<string[]>([]);
  const [hasCompletedTrip, setHasCompletedTrip] = useState(false);
  const [clearedNotice, setClearedNotice] = useState<object | null>(null);
  const title = queue[0];
  // Check active navigation on every visit before showing a queued notice.
  const noticeCheck = useMemo(
    () => enabled && inRecords && hasCompletedTrip && title && navigation
      ? { navigation, title }
      : null,
    [enabled, inRecords, hasCompletedTrip, title, navigation],
  );
  const currentNotice = noticeCheck === clearedNotice ? noticeCheck?.title : undefined;

  const refresh = useCallback(async () => {
    if (!enabled || !getGrowth) return;
    const request = latest.current.start();
    try {
      const growth = await getGrowth({ signal: request.signal });
      if (!request.isCurrent()) return;
      setHasCompletedTrip(growth.completed_sessions > 0);
      const previous = earned.current;
      if (previous) {
        const added = growth.achievements.filter(
          (title) => !previous.has(title),
        );
        if (added.length) setQueue((waiting) => [...waiting, ...added]);
      }
      earned.current = new Set([...(previous ?? []), ...growth.achievements]);
    } catch {
      // A notification lookup should not interrupt navigation or saved results.
    } finally {
      request.finish();
    }
  }, [enabled, getGrowth]);

  useEffect(() => {
    const requests = latest.current;
    earned.current = null;
    setQueue([]);
    setHasCompletedTrip(false);
    void refresh();
    window.addEventListener(growthSavedEvent, refresh);
    return () => {
      window.removeEventListener(growthSavedEvent, refresh);
      requests.cancel();
    };
  }, [refresh]);

  useEffect(() => {
    if (inRecords) void refresh();
  }, [inRecords, refresh]);

  useEffect(() => {
    if (!noticeCheck) return;
    const controller = new AbortController();
    void noticeCheck.navigation.active(controller.signal)
      .then((attempt) => {
        if (!attempt && !controller.signal.aborted) setClearedNotice(noticeCheck);
      })
      .catch(() => {
        // Keep the notice queued if the app cannot confirm navigation has ended.
      });
    return () => controller.abort();
  }, [noticeCheck]);

  useEffect(() => {
    if (!currentNotice) return;
    const timeout = window.setTimeout(
      () => setQueue((waiting) => waiting.slice(1)),
      2200,
    );
    return () => window.clearTimeout(timeout);
  }, [currentNotice]);

  return { currentNotice, refresh };
}
