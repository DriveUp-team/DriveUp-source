import { useState } from "react";
import { useDriveUpApi } from "../api/ApiContext";
import { feePeriod, policeBulletin } from "./academyDirectory";
import { IconBtn } from "./ui";
import "./local-pages.css";

const sections = [
  {
    title: "지도와 경로",
    sources: [
      ["지도와 장소 검색", "카카오맵 · 카카오 로컬", "https://developers.kakao.com/docs/latest/ko/local/common"],
      ["경로 · 예상 시간 · 통행료", "카카오모빌리티 길찾기", "https://developers.kakaomobility.com/guide/navi-api/directions"],
      ["도로 비율", "국토교통부 전국 표준 노드·링크로 도로 종류별 거리를 계산해요.", "https://www.data.go.kr/data/15165588/fileData.do"],
    ],
  },
  {
    title: "교통안전",
    sources: [
      ["사고 다발 구간", "한국도로교통공단 2024년 자료의 어린이·고령자 보행 사고와 자전거 사고 다발지역을 사용해요. 지도 핀은 경로가 해당 구간에 처음 들어가는 지점이에요.", "https://www.data.go.kr/data/15029185/standard.do"],
      ["실시간 사고·공사", "경기도교통정보센터", "https://openapigits.gg.go.kr/api/jsp/manual_getIncidentInfo.jsp"],
      ["국가 교통·돌발 정보", "국토교통부 국가교통정보센터", "https://www.data.go.kr/data/78100/linked.do"],
    ],
  },
  {
    title: "운전면허",
    sources: [
      ["학원 수강료", `경찰청 ${feePeriod} 공시`, policeBulletin],
      ["학원 위치", "소상공인시장진흥공단 상가정보, 경찰청 교육장 조회, 행정안전부 주소정보누리집, 국토교통부 토지이음, 전국자동차운전전문학원연합회, 카카오 장소 검색"],
      ["학원 지도", "웹 지도 OpenFreeMap · © OpenMapTiles · © OpenStreetMap contributors", "https://www.openstreetmap.org/copyright"],
      ["학과시험 문제집", "한국도로교통공단 공개 학과시험 문제은행 · 2026년 11월 30일 시행. 주제별 문제집은 DriveUp이 구성했어요.", "https://www.safedriving.or.kr/subExamBoard/selectSubExamBoardKorList.do"],
    ],
  },
];

export default function SourcesScreen({ onBack }: { onBack: () => void }) {
  const { source } = useDriveUpApi();
  const native = source.kind === "native";
  const [notice, setNotice] = useState("");
  const [manualCopy, setManualCopy] = useState("");

  async function copyLink(label: string, url: string) {
    setManualCopy("");
    try {
      await navigator.clipboard.writeText(url);
      setNotice(`${label} 출처 주소를 복사했어요.`);
    } catch {
      setManualCopy(url);
      setNotice("주소를 길게 눌러 복사해 주세요.");
    }
  }

  return (
    <section className="secondary-screen local-page sources-page" aria-labelledby="sources-title">
      <header>
        <IconBtn label="이전 화면으로" onClick={onBack}>←</IconBtn>
        <h1 id="sources-title">출처</h1>
      </header>
      {sections.map(({ title, sources }) => (
        <section key={title} className="sources-group" aria-label={title}>
          <h2>{title}</h2>
          <ul>
            {sources.map(([label, description, url]) => (
              <li key={label}>
                <h3>{label}</h3>
                <p>{description}</p>
                {url && (native
                  ? <button type="button" data-action="quiet" aria-label={`${label} 출처 주소 복사`}
                      onClick={() => void copyLink(label, url)}>주소 복사</button>
                  : <a href={url} target="_blank" rel="noreferrer" aria-label={`${label} 원문 보기`}>원문 보기 ↗</a>
                )}
                {url && url === manualCopy && <code>{url}</code>}
              </li>
            ))}
          </ul>
        </section>
      ))}
      <p className="sr-only" role="status">{notice}</p>
    </section>
  );
}
