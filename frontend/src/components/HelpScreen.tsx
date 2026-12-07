import { Button, IconBtn } from "./ui";
import { MAX_ENTRIES } from "../lib/tripHistory";
import "./local-pages.css";

export default function HelpScreen({
  onBack,
  onPreferences,
}: {
  onBack: () => void;
  onPreferences: () => void;
}) {
  return (
    <section
      className="secondary-screen local-page help-page"
      aria-labelledby="help-title"
    >
      <header>
        <IconBtn label="이전 화면으로" onClick={onBack}>
          ←
        </IconBtn>
        <h1 id="help-title">도움말</h1>
      </header>
      <section className="help-card" aria-labelledby="help-guide-title">
        <h2 id="help-guide-title">편한 길 찾기</h2>
        <ol>
          <li>홈에서 목적지를 골라요. 현재 위치에서 출발해요.</li>
          <li>부담스러운 회전과 100km당 추가 허용 시간을 설정해요.</li>
          <li>경로별 시간과 회전 횟수를 비교하고 안내를 시작해요.</li>
        </ol>
        <Button variant="light" onClick={onPreferences}>
          내 운전 성향 설정 <span aria-hidden="true">→</span>
        </Button>
      </section>
      <section className="help-questions" aria-labelledby="help-faq-title">
        <h2 id="help-faq-title">자주 묻는 질문</h2>
        <details>
          <summary data-action="quiet">현재 위치를 찾지 못해요</summary>
          <p>
            기기의 위치 사용을 켜고 DriveUp의 정확한 위치 권한을 허용해 주세요.
            웹에서는 브라우저의 위치 권한도 확인한 뒤 다시 시도해 주세요.
          </p>
        </details>
        <details>
          <summary data-action="quiet">
            장소와 성향은 어디에 저장되나요?
          </summary>
          <p>
            즐겨찾는 장소는 이 기기에 저장돼요. 앱이나 브라우저의 저장 데이터를
            지우면 삭제될 수 있어요. 운전 성향의 저장 위치는 성향 화면 하단에서
            확인할 수 있어요.
          </p>
        </details>
        <details>
          <summary data-action="quiet">
            지도나 경로 정보가 보이지 않아요
          </summary>
          <p>
            Wi-Fi나 모바일 데이터 연결을 확인한 뒤 지도를 다시 열어 주세요.
            경로가 보이지 않으면 목적지를 다시 검색해 주세요.
          </p>
        </details>
        <details>
          <summary data-action="quiet">경험치나 주행 기록이 없어요</summary>
          <p>
            안내가 끝나면 기록 탭의 ‘주행 기록’에서 결과와 경험치를 볼 수
            있어요.
          </p>
          <p>
            주행할 때 쓴 계정인지 확인하고, 목록을 아래로 당겨 새로고침해
            주세요.
          </p>
        </details>
        <details>
          <summary data-action="quiet">
            주행 기록은 몇 개까지 저장되나요?
          </summary>
          <p>
            이 기기에 저장되는 주행 기록은 최근 {MAX_ENTRIES}개까지 남아요.
            한도를 넘으면 오래된 기록부터 지워져요.
          </p>
          <p>
            회원 주행 기록은 목록 아래의 ‘이전 기록 더 보기’로 확인할 수 있어요.
          </p>
        </details>
        <details>
          <summary data-action="quiet">알림을 받을 수 있나요?</summary>
          <p>
            내 정보 → 환경 설정에서 주행 기록 저장과 아바타 레벨업 알림을 각각
            켜거나 끌 수 있어요. 알림은 앱을 사용하는 동안 결과 화면에 표시돼요.
          </p>
        </details>
      </section>
    </section>
  );
}
