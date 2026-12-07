import { nativeRequest } from "./native";
export async function openSelectedReplay(
  searchId: string,
  routeId: string,
  signal: AbortSignal,
) {
  if (!searchId || !routeId || signal.aborted) return;
  const result = await nativeRequest(
    "replay.guidance.prepare",
    { search_id: searchId, route_id: routeId, route_version: 1 },
    signal,
  );
  if (signal.aborted) return;
  if (
    !result ||
    typeof result !== "object" ||
    !("ticket" in result) ||
    typeof result.ticket !== "string"
  )
    throw new Error("선택 경로 안내를 준비하지 못했어요.");
  await nativeRequest(
    "replay.guidance.open",
    { ticket: result.ticket },
    signal,
  );
}
