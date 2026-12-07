/** Presentation input only. A provider adapter/contract is still pending. */
export type ConfirmedLanes = {
  routeId: string;
  routeVersion: number;
  guideId: string;
  labels: string[];
};
export function lanePreparationText(
  routeId: string,
  version: number,
  guideId: string,
  lanes?: ConfirmedLanes,
) {
  if (
    !lanes ||
    lanes.routeId !== routeId ||
    lanes.routeVersion !== version ||
    lanes.guideId !== guideId ||
    !lanes.labels.length ||
    lanes.labels.length > 12 ||
    !lanes.labels.every(
      (s) => typeof s === "string" && s.trim().length > 0 && s.length <= 40,
    )
  )
    return "차로 정보가 없어요. 다음 회전 안내를 확인해 주세요.";
  return "앞 회전에서 이용할 차로: " + [...new Set(lanes.labels)].join(" · ");
}
export default function LanePreparationPanel(props: {
  routeId: string;
  version: number;
  guideId: string;
  active: boolean;
  lanes?: ConfirmedLanes;
}) {
  if (!props.active) return null;
  return (
    <aside className="lane-preparation">
      <strong>회전 준비</strong>
      <p>
        {lanePreparationText(
          props.routeId,
          props.version,
          props.guideId,
          props.lanes,
        )}
      </p>
    </aside>
  );
}
