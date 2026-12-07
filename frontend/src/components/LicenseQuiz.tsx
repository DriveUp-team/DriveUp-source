import { useEffect, useRef, useState } from "react";
import studyingChick from "../assets/mascots/studying.png";
import { useBackLayer } from "../navigation/useScreenBack";
import AppIcon from "./AppIcon";
import LicensePracticeHistory from "./LicensePracticeHistory";
import LicenseQuizRound, { type PracticeLength } from "./LicenseQuizRound";
import questions from "./license-questions-20261130.json";
import { passengerCarQuestions } from "./license-passenger-car";
import "./license-quiz.css";

const topicQuestions = (topic: RegExp) =>
  questions.filter((item) => topic.test(item.question));

const books = [
  {
    id: "passenger",
    title: "승용차 기본 연습",
    description: "보통면허 준비에 맞춰 고른 일상 운전 문항이에요.",
    items: questions.filter((item) => passengerCarQuestions.has(item.id)),
  },
  {
    id: "mixed",
    title: "공식 문자형 전체",
    description: "보통·대형·특수 통합 문제은행에서 풀어요.",
    items: questions,
  },
  {
    id: "junction",
    title: "교차로와 신호",
    description: "교차로 통행과 신호 판단을 연습해요.",
    items: topicQuestions(/교차로|신호등|신호기|교통신호|비보호\s*좌회전/),
  },
  {
    id: "pedestrian",
    title: "보행자 보호",
    description: "횡단보도와 보호구역 문제를 풀어요.",
    items: topicQuestions(/보행자|횡단보도|(?:어린이|노인|장애인)\s*보호구역/),
  },
  {
    id: "weather",
    title: "악천후·야간 운전",
    description: "빗길, 눈길, 어두운 도로에서의 운전을 익혀요.",
    items: topicQuestions(
      /빙판|결빙|눈길|빗길|안개|폭우|강우|폭설|적설|악천후|도로\s*살얼음|야간|밤길|눈이 내|비가 내|미끄러운 노면/,
    ),
  },
  {
    id: "multiple",
    title: "두 개 고르기",
    description: "정답 두 개를 모두 찾는 유형에 집중해요.",
    items: questions.filter((item) => item.answer.length === 2),
  },
];
type Book = (typeof books)[number];

export default function LicenseQuiz({
  active = true,
  onBack,
}: {
  active?: boolean;
  onBack?: () => void;
}) {
  const [book, setBook] = useState<Book | null>(null);
  const [length, setLength] = useState<PracticeLength>("batches");
  const [historyOpen, setHistoryOpen] = useState(false);
  const lastBook = useRef<string | null>(null);
  const bookList = useRef<HTMLDivElement>(null);
  function leaveBook() {
    setBook(null);
  }
  useBackLayer(
    active && !historyOpen ? (book ? leaveBook : (onBack ?? null)) : null,
  );
  useEffect(() => {
    if (!book && lastBook.current) {
      bookList.current
        ?.querySelector<HTMLButtonElement>(`[data-book="${lastBook.current}"]`)
        ?.focus({ preventScroll: true });
    }
  }, [book]);
  if (historyOpen) {
    return (
      <LicensePracticeHistory
        active={active}
        onBack={() => setHistoryOpen(false)}
      />
    );
  }
  if (book)
    return (
      <LicenseQuizRound
        bookTitle={book.title}
        questions={book.items}
        length={length}
        onExit={leaveBook}
      />
    );

  return (
    <section
      className="license-quiz license-quiz-library"
      aria-labelledby="license-book-list-title"
    >
      <div className="license-quiz-library-scroll" ref={bookList}>
        <header className="license-quiz-library-heading">
          <div>
            <h2 id="license-book-list-title">문제집 선택</h2>
            <button
              type="button"
              className="license-quiz-history-link"
              onClick={() => setHistoryOpen(true)}
            >
              <AppIcon name="history" size={16} />
              문제풀이 기록
              <span aria-hidden="true">›</span>
            </button>
          </div>
          <img
            className="license-quiz-study-chick"
            src={studyingChick}
            width="88"
            height="88"
            alt=""
          />
        </header>
        <fieldset
          className="license-quiz-length"
          aria-label="한 번에 풀 문제 수"
        >
          <div>
            {(["batches", "all"] as const).map((value) => (
              <label key={value}>
                <input
                  type="radio"
                  name="license-practice-length"
                  value={value}
                  checked={length === value}
                  onChange={() => setLength(value)}
                />
                <span>{value === "all" ? "전체 한번에" : "10문제씩"}</span>
              </label>
            ))}
          </div>
        </fieldset>
        <ul className="license-quiz-books">
          {books.map((entry) => (
            <li key={entry.id}>
              <button
                type="button"
                data-book={entry.id}
                onClick={() => {
                  lastBook.current = entry.id;
                  setBook(entry);
                }}
              >
                <span className="license-quiz-book-copy">
                  <strong>{entry.title}</strong>
                  <span>{entry.description}</span>
                </span>
                <span className="license-quiz-book-count">
                  {entry.items.length}문항
                </span>
                <span aria-hidden="true" className="license-quiz-chevron">
                  ›
                </span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
