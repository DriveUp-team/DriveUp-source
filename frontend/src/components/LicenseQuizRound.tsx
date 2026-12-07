import { useEffect, useRef, useState, type Ref } from "react";
import { useDriveUpApi } from "../api/ApiContext";
import explainingChick from "../assets/mascots/explaining.png";
import {
  saveLicensePractice,
  type LicenseMistake,
  type LicenseQuestion,
} from "../lib/licensePracticeHistory";
import AppIcon from "./AppIcon";
import { Button } from "./ui";
import "./license-quiz.css";

const batchSize = 10;
export type PracticeLength = "batches" | "all";

export function LicenseQuizExplanation({
  title,
  explanation,
  statusRef,
}: {
  title: string;
  explanation: string;
  statusRef?: Ref<HTMLDivElement>;
}) {
  return (
    <div
      ref={statusRef}
      className="license-quiz-answer"
      role={statusRef ? "status" : undefined}
    >
      <strong>{title}</strong>
      {explanation.split("\n").map((paragraph, i) => (
        <p key={i}>{paragraph}</p>
      ))}
      <img
        className="license-quiz-explain-chick"
        src={explainingChick}
        width="62"
        height="62"
        alt=""
      />
    </div>
  );
}

export default function LicenseQuizRound({
  bookTitle,
  questions,
  length,
  onExit,
  retry = false,
}: {
  bookTitle: string;
  questions: readonly LicenseQuestion[];
  length: PracticeLength;
  onExit: () => void;
  retry?: boolean;
}) {
  const api = useDriveUpApi();
  const [deck] = useState(() => {
    const pool = [...questions];
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    return pool;
  });
  const [start, setStart] = useState(0);
  const roundSize =
    length === "all" ? deck.length : Math.min(batchSize, deck.length - start);
  const [position, setPosition] = useState(0);
  const [choices, setChoices] = useState<number[]>([]);
  const [checked, setChecked] = useState(false);
  const [mistakes, setMistakes] = useState<LicenseMistake[]>([]);
  const [recordSaved, setRecordSaved] = useState(false);
  const recordedStart = useRef<number | null>(null);
  const questionHeading = useRef<HTMLHeadingElement>(null);
  const quizBody = useRef<HTMLDivElement>(null);
  const result = useRef<HTMLDivElement>(null);
  const item = position < roundSize ? deck[start + position] : undefined;
  const remaining = deck.length - start - roundSize;
  const score = roundSize - mistakes.length;
  const title = retry ? "오답 다시 풀기" : bookTitle;
  const correct =
    item &&
    item.answer.length === choices.length &&
    item.answer.every((answer) => choices.includes(answer));
  useEffect(() => {
    quizBody.current?.scrollTo({ top: 0 });
    questionHeading.current?.focus({ preventScroll: true });
  }, [position, start]);
  useEffect(() => {
    if (checked) result.current?.scrollIntoView({ block: "nearest" });
  }, [checked]);

  function select(option: number) {
    if (checked || !item) return;
    setChoices((current) => {
      if (item.answer.length === 1) return [option];
      if (current.includes(option))
        return current.filter((value) => value !== option);
      if (current.length === item.answer.length) return current;
      return [...current, option];
    });
  }

  function advance() {
    if (!item) return;
    if (!checked) {
      if (choices.length !== item.answer.length) return;
      if (!correct) {
        const { id, question, options, answer, explanation } = item;
        setMistakes((current) => [
          ...current,
          {
            question: { id, question, options, answer, explanation },
            selected: [...choices].sort((a, b) => a - b),
          },
        ]);
      }
      setChecked(true);
      return;
    }
    if (position + 1 === roundSize) {
      if (recordedStart.current === start) return;
      recordedStart.current = start;
      setRecordSaved(
        saveLicensePractice(api, {
          bookTitle,
          correct: score,
          total: roundSize,
          mistakes,
          retry: retry || undefined,
        }),
      );
    }
    setChoices([]);
    setChecked(false);
    setPosition(position + 1);
  }

  return (
    <section className="license-quiz license-quiz-round" aria-label={title}>
      <header className="license-quiz-header">
        <button
          type="button"
          aria-label={retry ? "회차 상세로" : "문제집 목록으로"}
          onClick={onExit}
        >
          <span aria-hidden="true">‹</span>
        </button>
        <h2>{title}</h2>
        {item && (
          <span>
            {position + 1} / {roundSize}
          </span>
        )}
      </header>
      <div className="license-quiz-body" ref={quizBody}>
        {item ? (
          <>
            <progress
              max={roundSize}
              value={position + Number(checked)}
              aria-label="풀이 진행률"
            />
            <p className="license-quiz-meta">
              공식 문제 {item.id}번 ·{" "}
              {item.answer.length === 1
                ? "하나 선택"
                : `${item.answer.length}개 선택`}
            </p>
            <h3 ref={questionHeading} tabIndex={-1}>
              {item.question}
            </h3>
            <ol aria-label="선택지">
              {item.options.map((option, i) => {
                const answer = i + 1;
                const selected = choices.includes(answer);
                return (
                  <li key={answer}>
                    <button
                      type="button"
                      aria-pressed={selected}
                      disabled={checked}
                      data-result={
                        checked && item.answer.includes(answer)
                          ? "correct"
                          : checked && selected
                            ? "wrong"
                            : undefined
                      }
                      onClick={() => select(answer)}
                    >
                      <span className="license-quiz-option-number">
                        {answer}
                      </span>
                      <span>{option}</span>
                    </button>
                  </li>
                );
              })}
            </ol>
            {checked && (
              <LicenseQuizExplanation
                statusRef={result}
                title={
                  correct
                    ? "정답이에요"
                    : "정답은 " +
                      item.answer.map((answer) => answer + "번").join(", ") +
                      "이에요"
                }
                explanation={item.explanation}
              />
            )}
          </>
        ) : (
          <div className="license-quiz-result">
            <AppIcon name="book" size={30} />
            <h3 ref={questionHeading} tabIndex={-1}>
              연습을 마쳤어요!
            </h3>
            <p>
              {roundSize}문제 중 <strong>{score}문제</strong>를 맞혔어요.
            </p>
            {length === "batches" && (
              <p>
                전체 {deck.length}문제 중 {start + roundSize}문제 완료
              </p>
            )}
            <p className="license-quiz-record-note">
              {recordSaved
                ? "문제풀이 기록에 저장했어요."
                : "이 기기에 풀이 기록을 저장하지 못했어요."}
            </p>
          </div>
        )}
      </div>
      <footer>
        {item ? (
          <Button
            disabled={!checked && choices.length !== item.answer.length}
            onClick={advance}
          >
            {checked
              ? position + 1 === roundSize
                ? "결과 보기"
                : "다음 문제"
              : "정답 확인"}
          </Button>
        ) : (
          <>
            {remaining > 0 && (
              <Button
                onClick={() => {
                  setStart(start + roundSize);
                  setPosition(0);
                  setMistakes([]);
                }}
              >
                다음 {Math.min(batchSize, remaining)}문제 풀기
              </Button>
            )}
            <Button
              variant={remaining > 0 ? "light" : undefined}
              onClick={onExit}
            >
              {retry ? "오답 목록으로" : "문제집 고르기"}
            </Button>
          </>
        )}
      </footer>
    </section>
  );
}
