import { useEffect, useRef, useState } from "react";
import { useDriveUpApi } from "../api/ApiContext";
import {
  readLicensePractices,
  type LicensePracticeEntry,
} from "../lib/licensePracticeHistory";
import { useBackLayer } from "../navigation/useScreenBack";
import LicenseQuizRound, { LicenseQuizExplanation } from "./LicenseQuizRound";
import { Button, IconBtn } from "./ui";
import "./local-pages.css";
import "./license-practice-history.css";

const practiceTime = new Intl.DateTimeFormat("ko-KR", {
  dateStyle: "medium",
  timeStyle: "short",
});

export default function LicensePracticeHistory({
  active,
  onBack,
}: {
  active: boolean;
  onBack: () => void;
}) {
  const api = useDriveUpApi();
  const { entries, unavailable } = readLicensePractices(api);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const lastEntry = useRef<string | null>(null);
  const list = useRef<HTMLUListElement>(null);
  const selected = entries.find((entry) => entry.id === selectedId);

  function closeReview() {
    if (retrying) setRetrying(false);
    else if (selected) setSelectedId(null);
    else onBack();
  }
  useBackLayer(active ? closeReview : null);
  useEffect(() => {
    if (selectedId && !retrying) heading.current?.focus();
    if (!selectedId && lastEntry.current) {
      list.current
        ?.querySelector<HTMLButtonElement>(
          `[data-practice-id="${CSS.escape(lastEntry.current)}"]`,
        )
        ?.focus({ preventScroll: true });
    }
  }, [selectedId, retrying]);

  if (selected?.mistakes?.length && retrying) {
    return (
      <div className="license-practice-retry">
        <LicenseQuizRound
          retry
          bookTitle={selected.bookTitle}
          questions={selected.mistakes.map(({ question }) => question)}
          length="all"
          onExit={closeReview}
        />
      </div>
    );
  }

  return (
    <section
      className="secondary-screen local-page license-practice-history-page"
      aria-labelledby="license-history-title"
    >
      <header>
        <IconBtn
          label="이전 화면으로"
          onClick={selected ? closeReview : onBack}
        >
          ←
        </IconBtn>
        <h1 id="license-history-title" ref={heading} tabIndex={-1}>
          {selected ? "오답 다시 보기" : "문제풀이 기록"}
        </h1>
      </header>
      {!selected && unavailable && (
        <p role="alert" className="local-page-error">
          일부 기록을 불러오지 못했어요.
        </p>
      )}
      {selected ? (
        <RoundReview entry={selected} onRetry={() => setRetrying(true)} />
      ) : entries.length ? (
        <>
          <p className="license-practice-history-note">
            이 기기에서 마친 연습을 최신순으로 보여줘요.
          </p>
          <ul className="license-practice-history-list" ref={list}>
            {entries.map(
              ({ id, bookTitle, correct, total, finishedAt, retry }) => (
                <li key={id}>
                  <button
                    type="button"
                    data-practice-id={id}
                    onClick={() => {
                      lastEntry.current = id;
                      setSelectedId(id);
                    }}
                  >
                    <strong>{bookTitle}</strong>
                    <span className="license-practice-score">
                      {correct} / {total} 정답
                    </span>
                    <time dateTime={new Date(finishedAt).toISOString()}>
                      {practiceTime.format(finishedAt)}
                      {retry && " · 오답 연습"}
                    </time>
                  </button>
                </li>
              ),
            )}
          </ul>
        </>
      ) : !unavailable ? (
        <div className="license-practice-history-empty">
          <h2>아직 풀이 기록이 없어요</h2>
          <p>학과시험 문제집에서 연습을 마치면 여기에 기록돼요.</p>
        </div>
      ) : null}
    </section>
  );
}

function RoundReview({
  entry,
  onRetry,
}: {
  entry: LicensePracticeEntry;
  onRetry: () => void;
}) {
  const { bookTitle, correct, total, mistakes } = entry;
  return (
    <>
      <h2>{bookTitle}</h2>
      <p className="license-practice-history-note">
        {total}문제 중 {correct}문제 정답
      </p>
      {!mistakes ? (
        <p className="license-practice-history-note">
          이 회차에는 점수만 저장돼 있어요. 새로 마친 회차부터 틀린 문제와
          해설을 볼 수 있어요.
        </p>
      ) : mistakes.length === 0 ? (
        <p className="license-practice-history-note">
          이 회차는 모두 맞혔어요.
        </p>
      ) : (
        <>
          <Button className="license-practice-retry-button" onClick={onRetry}>
            틀린 {mistakes.length}문제 다시 풀기
          </Button>
          <div className="license-practice-review">
            {mistakes.map(({ question, selected }, index) => (
              <details key={question.id} open={index === 0}>
                <summary>
                  <span>공식 문제 {question.id}번</span>
                  <strong>{question.question}</strong>
                </summary>
                <ol aria-label="선택지">
                  {question.options.map((option, optionIndex) => {
                    const number = optionIndex + 1;
                    const correctOption = question.answer.includes(number);
                    const chosen = selected.includes(number);
                    return (
                      <li
                        key={number}
                        data-review-answer={
                          correctOption
                            ? "correct"
                            : chosen
                              ? "wrong"
                              : undefined
                        }
                      >
                        <span>{option}</span>
                        {(correctOption || chosen) && (
                          <strong>
                            {correctOption
                              ? chosen
                                ? "정답 · 내 답"
                                : "정답"
                              : "내 답"}
                          </strong>
                        )}
                      </li>
                    );
                  })}
                </ol>
                <LicenseQuizExplanation
                  title="해설"
                  explanation={question.explanation}
                />
              </details>
            ))}
          </div>
        </>
      )}
    </>
  );
}
