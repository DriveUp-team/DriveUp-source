import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
} from "react";
import type { OnboardingAction } from "../api/types";
import prepare from "../assets/mascots/prepare.png";
import { useScreenBack } from "../navigation/useScreenBack";
import type { PreferenceLevel, Preferences } from "../types/driveUp";
import "./member-onboarding.css";

const rightTurnLine = "차가 계속 지나가는데, 우회전해야 해요.";
const axes = [
  {
    key: "left_turn",
    label: "좌회전 부담",
    questions: ["큰 교차로에서 신호를 기다려, 좌회전해요."],
  },
  {
    key: "uturn",
    label: "유턴 부담",
    questions: ["목적지를 지나쳐서, 갑작스럽게 유턴을 해야 해요."],
  },
  {
    key: "congestion",
    label: "혼잡 부담",
    questions: ["퇴근길이라 길이 막혀서, 앞차가 가다 서기를 반복해요."],
  },
  {
    key: "right_turn",
    label: "우회전 부담",
    questions: ["골목에서 큰길로 나가요. " + rightTurnLine],
  },
  {
    key: "complex_maneuver",
    label: "복잡 안내 부담",
    questions: [
      "표지판이 여러 개인 고가도로 갈림길에서, 내비를 보고 방향을 골라요.",
      "큰길에 합류하자마자 갈림길이 나와, 바로 차선을 바꿔야 해요.",
    ],
  },
] as const;

type Axis = (typeof axes)[number];
type AxisKey = Axis["key"];
type Score = PreferenceLevel | null;
type Answer = number | "unknown";

const levels = [0, 1, 2, 3, 4] as const;
const levelNames = ["없음", "낮음", "보통", "높음", "매우 높음"];
const scenarioOptions = [
  "별거 아니에요",
  "크게 어렵진 않아요",
  "조금 신경 쓰여요",
  "어려워요",
  "많이 어려워요",
].map((label, value) => ({ label, value }));
const minuteOptions = [0, 5, 10, 15, 20, 30].map((value) => ({
  label: value + "분",
  value,
}));
const questions = axes.flatMap((axis) =>
  axis.questions.map((context) => ({ axis: axis.key, context })),
);
const timeIndex = questions.length;
const timeTitle = "100km를 간다면, 편한 길에 몇 분 더 써도 괜찮아요?";
const timeContext = "같은 100km라도, 편한 길은 더 걸릴 수 있어요.";
const scenarioTitle = "이 상황, 운전하기 어때요?";
const letterInterval = 19;

function splitPhrases(text: string) {
  return text.endsWith(rightTurnLine)
    ? [text.slice(0, -rightTurnLine.length).trimEnd(), rightTurnLine].filter(
        Boolean,
      )
    : text.split(/(?<=[.,])\s+(?=\S)/u);
}

function Phrases({
  text,
  animate = false,
}: {
  text: string;
  animate?: boolean;
}) {
  let offset = 0;
  const phrases = splitPhrases(text);
  const content = phrases.map((phrase, phraseIndex) => {
    const start = offset;
    const letters = Array.from(phrase);
    offset += letters.length + 1;
    return (
      <span key={phraseIndex}>
        {phraseIndex > 0 && " "}
        <span
          className={
            phrase === rightTurnLine
              ? "question-phrase question-single-line"
              : "question-phrase"
          }
        >
          {animate
            ? letters.map((letter, index) => (
                <span
                  key={index}
                  className="question-letter"
                  style={
                    {
                      "--letter-delay": (start + index) * letterInterval + "ms",
                    } as CSSProperties
                  }
                >
                  {letter}
                </span>
              ))
            : phrase}
        </span>
      </span>
    );
  });
  if (!animate) return content;
  return (
    <>
      <span className="sr">{text}</span>
      <span aria-hidden="true">{content}</span>
    </>
  );
}

function calculate(
  answers: ReadonlyArray<Answer | undefined>,
  initial: Preferences,
) {
  const scores = axes.map((axis) => {
    const ratings = answers.filter(
      (value, index): value is number =>
        questions[index]?.axis === axis.key && typeof value === "number",
    );
    const value = ratings.length
      ? levels[
          Math.round(
            ratings.reduce((sum, rating) => sum + rating, 0) / ratings.length,
          )
        ]
      : (initial[axis.key] ?? null);
    return { ...axis, value, answered: ratings.length > 0 };
  });
  const time = answers[timeIndex];
  return {
    scores,
    minutes:
      typeof time === "number"
        ? time
        : (initial.max_extra_minutes_per_100km ?? initial.max_extra_minutes),
  };
}

function scoreText(value: Score) {
  return value === null ? "미설정" : value + " · " + levelNames[value];
}

function ChoiceCard({
  label,
  checked,
  onSelect,
  delay,
}: {
  label: string;
  checked: boolean;
  onSelect(): void;
  delay: number | null;
}) {
  const [focused, setFocused] = useState(false);
  const animate = delay !== null && !focused;
  return (
    <label
      className={"choice" + (animate ? " choice-enter" : "")}
      style={
        animate
          ? ({ "--choice-delay": delay + "ms" } as CSSProperties)
          : undefined
      }
      onFocus={() => setFocused(true)}
    >
      <span>{label}</span>
      <input
        type="radio"
        name="onboarding-answer"
        checked={checked}
        onChange={onSelect}
      />
    </label>
  );
}

function ScorePicker({
  axis,
  value,
  onCancel,
  onSelect,
}: {
  axis: Axis;
  value: Score;
  onCancel(): void;
  onSelect(value: Score): void;
}) {
  const optional = axis.key === "right_turn" || axis.key === "complex_maneuver";
  const options: readonly Score[] = optional ? [null, ...levels] : levels;
  const start = Math.max(0, options.indexOf(value));
  const [selected, setSelected] = useState(start);
  const sheetRef = useRef<HTMLDialogElement>(null);
  const wheelRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const dialog = sheetRef.current;
    const wheel = wheelRef.current;
    if (!dialog || !wheel) return;
    const trigger = document.activeElement;
    dialog.showModal();
    const row = wheel.firstElementChild as HTMLElement | null;
    wheel.scrollTop = start * (row?.offsetHeight ?? 0);
    wheel.focus({ preventScroll: true });
    return () => {
      dialog.close();
      if (trigger instanceof HTMLElement)
        trigger.focus({ preventScroll: true });
    };
  }, [start]);

  const bounded = (index: number) =>
    Math.min(options.length - 1, Math.max(0, index));

  function updateSelection(index: number) {
    const next = bounded(index);
    const wheel = wheelRef.current;
    const row = wheel?.firstElementChild as HTMLElement | null;
    setSelected(next);
    if (wheel && row) wheel.scrollTop = next * row.offsetHeight;
  }

  function centeredIndex() {
    const wheel = wheelRef.current;
    const row = wheel?.firstElementChild as HTMLElement | null;
    return wheel && row?.offsetHeight
      ? bounded(Math.round(wheel.scrollTop / row.offsetHeight))
      : selected;
  }

  return (
    <dialog
      className="picker"
      ref={sheetRef}
      aria-labelledby="onboarding-picker-title"
      onCancel={(event) => {
        event.preventDefault();
        onCancel();
      }}
    >
      <div className="picker-header">
        <h2 id="onboarding-picker-title">{axis.label}</h2>
        <button className="secondary" type="button" onClick={onCancel}>
          닫기
        </button>
      </div>
      <div className="picker-area">
        <div className="picker-selected" aria-hidden="true" />
        <div
          className="picker-wheel"
          ref={wheelRef}
          role="listbox"
          tabIndex={0}
          aria-labelledby="onboarding-picker-title"
          aria-activedescendant={"onboarding-level-" + selected}
          onScroll={() => setSelected(centeredIndex())}
          onKeyDown={(event) => {
            switch (event.key) {
              case "ArrowUp":
                event.preventDefault();
                updateSelection(selected - 1);
                break;
              case "ArrowDown":
                event.preventDefault();
                updateSelection(selected + 1);
                break;
              case "Home":
                event.preventDefault();
                updateSelection(0);
                break;
              case "End":
                event.preventDefault();
                updateSelection(options.length - 1);
                break;
              case "Enter":
              case " ":
                event.preventDefault();
                onSelect(options[centeredIndex()]);
                break;
            }
          }}
        >
          {options.map((option, index) => (
            <div
              key={index}
              id={"onboarding-level-" + index}
              className="picker-option"
              role="option"
              aria-selected={index === selected}
              onClick={() => updateSelection(index)}
            >
              {scoreText(option)}
            </div>
          ))}
        </div>
      </div>
      <button
        type="button"
        className="primary"
        onClick={() => onSelect(options[centeredIndex()])}
      >
        선택
      </button>
    </dialog>
  );
}

const confettiColors = ["#3182f6", "#ffc646", "#69cdb6", "#a990eb", "#f4978a"];

function WelcomeScreen({ goHome }: { goHome(): void }) {
  useEffect(() => {
    const timeout = window.setTimeout(goHome, 3300);
    return () => window.clearTimeout(timeout);
  }, [goHome]);

  return (
    <section className="view onboarding-welcome">
      <strong className="brand">DriveUp</strong>
      <div className="confetti" aria-hidden="true">
        {Array.from({ length: 34 }, (_, index) => {
          const side = index % 2 ? -1 : 1;
          const spread = 37 + ((index * 31) % 106);
          const turn = side * (105 + ((index * 43) % 173));
          return (
            <span
              key={index}
              style={
                {
                  "--piece-color":
                    confettiColors[index % confettiColors.length],
                  "--piece-width": index % 3 ? "6px" : "4px",
                  "--piece-height": index % 4 ? "9px" : "5px",
                  "--piece-radius": index % 4 ? "2px" : "50%",
                  "--piece-delay": 270 + ((index * 37) % 215) + "ms",
                  "--piece-duration": 2110 + ((index * 59) % 475) + "ms",
                  "--piece-out":
                    "calc(min(168px, 50cqi - 8px) * " +
                    (side * spread) / 142 +
                    ")",
                  "--piece-rise":
                    -(40 + Math.round(((index * 19) % 76) * 1.17)) + "px",
                  "--piece-end":
                    side * (spread + 8 + ((index * 12) % 42)) + "px",
                  "--piece-drop": 165 + ((index * 29) % 171) + "px",
                  "--piece-turn": turn + "deg",
                  "--piece-spin": turn * 2 + "deg",
                } as CSSProperties
              }
            />
          );
        })}
      </div>
      <div className="onboarding-welcome-copy">
        <div className="welcome-icon" aria-hidden="true">
          <span className="welcome-badge">
            <svg viewBox="0 0 48 48" width="44" height="44" fill="none">
              <path
                pathLength="1"
                d="m10 24 9 9 19-19"
                stroke="currentColor"
                strokeWidth="5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </span>
          <img
            className="welcome-chick"
            src={prepare}
            width={44}
            height={44}
            alt=""
          />
        </div>
        <h1 tabIndex={-1}>환영해요!</h1>
        <p>나에게 편한 길을 찾아볼 준비가 됐어요.</p>
      </div>
      <button className="primary" type="button" onClick={() => goHome()}>
        홈으로
      </button>
    </section>
  );
}

type Props = {
  initialPreferences: Preferences;
  onFinish(action: OnboardingAction): Promise<void>;
  onHome(skipped: boolean): void;
};

export default function MemberOnboardingSurvey({
  initialPreferences,
  onFinish,
  onHome,
}: Props) {
  const [screen, setScreen] = useState<
    "intro" | "question" | "result" | "welcome"
  >("intro");
  const [step, setStep] = useState(0);
  const [animate, setAnimate] = useState(false);
  const [answers, setAnswers] = useState<Array<Answer | undefined>>([]);
  const visited = useRef(new Set<number>());
  const [overrides, setOverrides] = useState<Partial<Record<AxisKey, Score>>>(
    {},
  );
  const [editedMinutes, setEditedMinutes] = useState<string | null>(null);
  const [picker, setPicker] = useState<Axis | null>(null);
  const [saveError, setSaveError] = useState("");
  const [invalidTime, setInvalidTime] = useState(false);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const mounted = useRef(false);
  const continued = useRef(false);
  const shell = useRef<HTMLElement>(null);
  const minutesInput = useRef<HTMLInputElement>(null);

  const recommendation = calculate(answers, initialPreferences);
  const minutesText = editedMinutes ?? String(recommendation.minutes);
  const scoreRows = recommendation.scores.map((score) => {
    const override = overrides[score.key];
    return {
      ...score,
      current: override === undefined ? score.value : override,
    };
  });

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useLayoutEffect(() => {
    window.scrollTo(0, 0);
    shell.current?.querySelector("h1")?.focus({ preventScroll: true });
  }, [screen, step]);

  const goHome = useCallback(
    (skipped = false) => {
      if (continued.current) return;
      continued.current = true;
      onHome(skipped);
    },
    [onHome],
  );

  function openQuestion(next: number) {
    setAnimate(!visited.current.has(next));
    visited.current.add(next);
    setStep(next);
    setScreen("question");
  }

  function goBack() {
    if (savingRef.current) return;
    if (picker) {
      setPicker(null);
    } else if (screen === "welcome") {
      goHome();
    } else if (screen === "result") {
      setSaveError("");
      setInvalidTime(false);
      openQuestion(timeIndex);
    } else if (step > 0) {
      openQuestion(step - 1);
    } else {
      setScreen("intro");
    }
  }

  useScreenBack(saving || screen !== "intro" ? goBack : null);

  async function save(action: OnboardingAction) {
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setSaveError("");
    try {
      await onFinish(action);
      if (!mounted.current) return;
      if (action.action === "skip") goHome(true);
      else setScreen("welcome");
    } catch {
      if (mounted.current) {
        setSaveError("설정을 저장하지 못했어요. 잠시 후 다시 시도해 주세요.");
      }
    } finally {
      savingRef.current = false;
      if (mounted.current) setSaving(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (savingRef.current) return;
    const minutes = Number(minutesText);
    if (
      !minutesText.trim() ||
      !Number.isInteger(minutes) ||
      minutes < 0 ||
      minutes > 30
    ) {
      setInvalidTime(true);
      minutesInput.current?.focus();
      return;
    }
    const preferences: Preferences = {
      ...initialPreferences,
      max_extra_minutes_per_100km: minutes,
    };
    for (const { key, current } of scoreRows) {
      if (current !== null) preferences[key] = current;
      else if (key === "right_turn" || key === "complex_maneuver")
        delete preferences[key];
    }
    void save({ action: "complete", preferences });
  }

  const time = step === timeIndex;
  const progress = Math.round(((step + 1) / (timeIndex + 1)) * 100);
  const title = time ? timeTitle : scenarioTitle;
  const context = time ? timeContext : questions[step].context;
  const options = [
    ...(time ? minuteOptions : scenarioOptions),
    {
      value: "unknown" as const,
      label: time ? "잘 모르겠어요" : "경험이 없어요",
    },
  ];
  const animationStart =
    Math.max(Array.from(title).length, Array.from(context).length) *
    letterInterval;

  return (
    <div className="du-onboarding">
      <main className="shell" ref={shell}>
        {screen === "intro" && (
          <section
            className={visited.current.size === 0 ? "view intro-enter" : "view"}
            aria-busy={saving}
          >
            <strong className="brand intro-copy">DriveUp</strong>
            <div className="intro-banner">
              <img
                className="mascot"
                src={prepare}
                width={97}
                height={97}
                alt=""
              />
              <h1 className="intro-copy" tabIndex={-1}>
                내게 편한 길을
                <br />
                함께 찾아봐요
              </h1>
              <p className="intro-copy">
                운전할 때 느끼는 부담을 물어보고 경로 성향을 추천해요.
              </p>
            </div>
            <div className="intro-detail">
              <strong className="intro-copy">총 7문항</strong>
              <p className="intro-copy">
                답변으로 추천한 값은 완료하기 전에 직접 조정할 수 있어요.
              </p>
            </div>
            <div className="actions">
              {saveError && (
                <p role="alert" className="form-error">
                  {saveError}
                </p>
              )}
              <button
                className="primary"
                type="button"
                disabled={saving}
                onClick={() => {
                  setSaveError("");
                  openQuestion(0);
                }}
              >
                <span className="intro-copy">설문 시작하기</span>
              </button>
              <button
                className="secondary"
                type="button"
                disabled={saving}
                onClick={() => void save({ action: "skip" })}
              >
                <span className="intro-copy">
                  {saving ? "저장 중…" : "나중에 설정할게요"}
                </span>
              </button>
            </div>
          </section>
        )}

        {screen === "question" && (
          <section className="view question" key={step}>
            <div className="step-top">
              <button
                className="back"
                type="button"
                aria-label="이전 화면으로"
                onClick={goBack}
              >
                ←
              </button>
              <span className="step-count">{progress}%</span>
            </div>
            <progress max={100} value={progress} aria-label="설문 진행" />
            <div className="question-stage">
              <div className="question-slot">
                {questions.map((question, index) => (
                  <div
                    className="question-heading question-measure"
                    aria-hidden="true"
                    key={index}
                  >
                    <div className="question-overline">
                      <Phrases text={scenarioTitle} />
                    </div>
                    <p className="question-context">
                      <Phrases text={question.context} />
                    </p>
                  </div>
                ))}
                <div
                  className="question-heading question-measure"
                  aria-hidden="true"
                >
                  <div className="question-overline">
                    <Phrases text={timeTitle} />
                  </div>
                  <p className="question-context">
                    <Phrases text={timeContext} />
                  </p>
                </div>
                <div className="question-heading">
                  <h1
                    className="question-overline"
                    id="onboarding-question"
                    tabIndex={-1}
                  >
                    <Phrases text={title} animate={animate} />
                  </h1>
                  <p className="question-context" id="onboarding-context">
                    <Phrases text={context} animate={animate} />
                  </p>
                </div>
              </div>
              <form
                className="question-form"
                onSubmit={(event) => {
                  event.preventDefault();
                  if (answers[step] === undefined) return;
                  if (time) setScreen("result");
                  else openQuestion(step + 1);
                }}
              >
                <fieldset
                  className={time ? "choices time" : "choices"}
                  aria-labelledby="onboarding-question"
                  aria-describedby="onboarding-context"
                >
                  {options.map(({ value, label }, index) => (
                    <ChoiceCard
                      key={value}
                      label={label}
                      checked={answers[step] === value}
                      delay={animate ? animationStart + index * 115 : null}
                      onSelect={() => {
                        setAnswers((previous) => {
                          const next = [...previous];
                          next[step] = value;
                          return next;
                        });
                      }}
                    />
                  ))}
                </fieldset>
                <div className="actions">
                  <button
                    className="primary"
                    type="submit"
                    disabled={answers[step] === undefined}
                  >
                    {time ? "추천 성향 보기" : "다음"}
                  </button>
                </div>
              </form>
            </div>
          </section>
        )}

        {screen === "result" && (
          <section className="view results" aria-busy={saving}>
            <div className="step-top">
              <button
                className="back"
                type="button"
                aria-label="마지막 문항으로"
                onClick={goBack}
                disabled={saving}
              >
                ←
              </button>
            </div>
            <div className="result-title">
              <h1 tabIndex={-1}>추천 운전 성향</h1>
              <p>
                점수가 높을수록 그 상황이 적은 길을 더 선호해요.
                <br />각 값을 직접 조정할 수 있어요.
              </p>
            </div>
            <div className="insight">
              <p>
                {recommendation.scores.some((score) => score.answered)
                  ? "답변을 바탕으로 항목별 추천 점수를 정했어요."
                  : "운전 상황에 답한 항목이 없어 기본값을 사용했어요."}
              </p>
            </div>
            <form className="result-title" onSubmit={submit} noValidate>
              <div className="score-list">
                {scoreRows.map((axis) => (
                  <div className="score" key={axis.key}>
                    <span
                      className="score-label"
                      id={"onboarding-label-" + axis.key}
                    >
                      {axis.label}
                    </span>
                    <button
                      className="score-picker"
                      type="button"
                      aria-haspopup="dialog"
                      aria-labelledby={
                        "onboarding-label-" +
                        axis.key +
                        " onboarding-value-" +
                        axis.key
                      }
                      disabled={saving}
                      onClick={() => setPicker(axis)}
                    >
                      <span id={"onboarding-value-" + axis.key}>
                        {scoreText(axis.current)}
                      </span>
                      <span className="picker-chevron" aria-hidden="true" />
                    </button>
                  </div>
                ))}
              </div>
              <div className="minutes">
                <div>
                  <label htmlFor="onboarding-minutes">
                    100km당 추가 허용 시간
                  </label>
                  <span id="onboarding-minutes-hint">
                    0~30분 사이로 정해요.
                  </span>
                </div>
                <div>
                  <input
                    ref={minutesInput}
                    id="onboarding-minutes"
                    type="number"
                    inputMode="numeric"
                    min={0}
                    max={30}
                    step={1}
                    required
                    aria-describedby="onboarding-minutes-hint"
                    aria-invalid={invalidTime || undefined}
                    disabled={saving}
                    value={minutesText}
                    onChange={(event) => {
                      setEditedMinutes(
                        event.target.value === String(recommendation.minutes)
                          ? null
                          : event.target.value,
                      );
                      setInvalidTime(false);
                    }}
                  />
                  <span className="unit">분</span>
                </div>
              </div>
              <p className="form-note">
                나중에 ‘내 정보 → 내 운전 성향’에서 바꿀 수 있어요.
              </p>
              {invalidTime && (
                <p role="alert" className="form-error">
                  추가 시간을 0~30 사이의 정수로 입력해 주세요.
                </p>
              )}
              {saveError && (
                <p role="alert" className="form-error">
                  {saveError}
                </p>
              )}
              <div className="actions">
                <button className="primary" type="submit" disabled={saving}>
                  {saving ? "저장 중…" : "완료"}
                </button>
                <button
                  className="secondary"
                  type="button"
                  disabled={saving}
                  onClick={() => {
                    setOverrides({});
                    setEditedMinutes(null);
                    setInvalidTime(false);
                    setSaveError("");
                  }}
                >
                  추천값으로 되돌리기
                </button>
              </div>
            </form>
          </section>
        )}

        {screen === "welcome" && <WelcomeScreen goHome={goHome} />}

        {picker && (
          <ScorePicker
            axis={picker}
            value={
              scoreRows.find((row) => row.key === picker.key)?.current ?? null
            }
            onCancel={() => setPicker(null)}
            onSelect={(value) => {
              setOverrides((previous) => ({
                ...previous,
                [picker.key]:
                  value ===
                  recommendation.scores.find(
                    (score) => score.key === picker.key,
                  )?.value
                    ? undefined
                    : value,
              }));
              setPicker(null);
            }}
          />
        )}
      </main>
    </div>
  );
}
