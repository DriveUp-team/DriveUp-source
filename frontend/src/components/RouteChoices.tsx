import type { RouteAnalysis } from "../types/driveUp";
import RouteCard from "./RouteCard";
import { routeDifferences } from "../lib/routeDifferences";
import { countText, congestionText } from "../lib/format";
import "./route-choices.css";

export type RouteChoiceData = Pick<
  RouteAnalysis,
  "mode" | "routes" | "fastest_route_id"
>;

export default function RouteChoices({
  data,
  selected,
  onSelect,
}: {
  data: RouteChoiceData;
  selected: string | null;
  onSelect: (id: string) => void;
}) {
  const fastest = data.routes.find((r) => r.id === data.fastest_route_id);
  const choice = data.routes.find((r) => r.id === selected);
  return (
    <div className="route-choices">
      <div
        role="radiogroup"
        aria-label="경로 후보"
        className="route-choices-grid"
      >
        {data.routes.map((route) => {
          return (
            <RouteCard
              key={route.id}
              route={route}
              compact
              source={data.mode}
              isFastest={route.id === data.fastest_route_id}
              facts={fastest && fastest.id !== route.id ? routeDifferences(route, fastest) : []}
              selected={selected === route.id}
              onSelect={() => onSelect(route.id)}
            />
          );
        })}
      </div>
      {choice && (
        <details className="route-choice-details" key={choice.id}>
          <summary data-action="quiet">선택한 경로 자세히</summary>
          <dl>
            <div>
              <dt>우회전</dt>
              <dd>{countText(choice.right_turn_count ?? null)}</dd>
            </div>
            <div>
              <dt>혼잡</dt>
              <dd>{congestionText(choice.congestion)}</dd>
            </div>
          </dl>
          <p>회전 횟수는 경로 응답의 안내 기준입니다.</p>
        </details>
      )}
    </div>
  );
}
