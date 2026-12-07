import type { MockDemoHints } from "../api/types";
import AppIcon from "./AppIcon";
import Mascot from "./Mascot";

// Design examples only. Selecting a suggestion still goes through searchPlaces.
const practice = [
  ["여의도 한강공원", "주말 오전 한산 · 평면 주차장", "넓은 주차장"],
  ["잠실 종합운동장", "진입 차로가 넓고 합류가 여유로워요", "직진 위주"],
  ["서울역", "서부역 진입로가 덜 복잡해요", "우회 진입"],
] as const;

export function SearchTip() {
  return (
    <div className="search-tip">
      <Mascot pose="search" className="search-tip-mascot" />
      <div>
        <strong>
          <AppIcon name="bulb" size={15} />
          초보 운전 팁
        </strong>
        <p>
          처음 가는 길은 출발 전에 경로 비교에서 좌회전 횟수를 먼저 확인해
          보세요.
        </p>
      </div>
    </div>
  );
}

export default function SearchStart({
  demo,
  onSearch,
}: {
  demo: MockDemoHints;
  onSearch: (query: string) => void;
}) {
  return (
    <div className="search-start">
      <div>
        <p className="search-section-label">추천 검색어</p>
        <div className="search-suggestions">
          {demo.suggestions.map((s) => (
            <button
              data-action="chip"
              key={s}
              type="button"
              className="search-chip"
              onClick={() => onSearch(s)}
            >
              {s}
            </button>
          ))}
        </div>
      </div>
      <section className="search-section" aria-labelledby="search-practice">
        <h2 id="search-practice">연습하기 좋은 장소 · 예시</h2>
        <ul aria-label="연습하기 좋은 장소">
          {practice.map(([name, description, badge]) => (
            <li key={name}>
              <button
                data-action="card"
                type="button"
                className="practice-place"
                onClick={() => onSearch(name)}
              >
                <span className="practice-place-icon">
                  <AppIcon name="parking" size={17} />
                </span>
                <span className="practice-place-copy">
                  <strong>{name}</strong>
                  <span>{description}</span>
                </span>
                <span className="practice-place-badge">{badge}</span>
              </button>
            </li>
          ))}
        </ul>
      </section>
      <SearchTip />
      <p className="search-demo-note">
        시연용: ‘{demo.noResultQuery}’ 검색 시 결과 없음, ‘{demo.failureQuery}’
        검색 시 연결 실패 상태를 볼 수 있어요.
      </p>
    </div>
  );
}
