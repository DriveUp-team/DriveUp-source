import { lazy, Suspense, useId, useState } from "react";
import AcademyCommunity from "./AcademyCommunity";
import { LoadingStatus } from "./ui";
import "./license-hub.css";

const LicenseQuiz = lazy(() => import("./LicenseQuiz"));
const tabs = [
  ["academies", "운전학원 비교"],
  ["workbooks", "학과시험 문제집"],
] as const;
type LicenseTab = (typeof tabs)[number][0];

export default function LicenseHub() {
  const id = useId();
  const [tab, setTab] = useState<LicenseTab>("academies");
  const [openedWorkbooks, setOpenedWorkbooks] = useState(false);

  function select(next: LicenseTab) {
    if (next === "workbooks") setOpenedWorkbooks(true);
    setTab(next);
  }

  return (
    <section className="license-hub" aria-label="운전면허">
      <div
        className="license-tabs"
        role="tablist"
        aria-label="운전면허"
        data-native-map-overlay
      >
        {tabs.map(([key, label]) => (
          <button
            type="button"
            key={key}
            role="tab"
            id={`${id}-tab-${key}`}
            aria-controls={`${id}-panel-${key}`}
            aria-selected={tab === key}
            tabIndex={tab === key ? 0 : -1}
            onClick={() => select(key)}
            onKeyDown={(event) => {
              let next: LicenseTab;
              if (event.key === "Home") next = "academies";
              else if (event.key === "End") next = "workbooks";
              else if (event.key === "ArrowLeft" || event.key === "ArrowRight")
                next = key === "academies" ? "workbooks" : "academies";
              else return;
              event.preventDefault();
              select(next);
              document.getElementById(`${id}-tab-${next}`)?.focus();
            }}
          >
            {label}
          </button>
        ))}
      </div>
      {tabs.map(([key]) => (
        <div
          key={key}
          className="license-panel"
          role="tabpanel"
          id={`${id}-panel-${key}`}
          aria-labelledby={`${id}-tab-${key}`}
          hidden={tab !== key}
        >
          {key === "academies" ? (
            <AcademyCommunity active={tab === key} />
          ) : openedWorkbooks ? (
            <Suspense
              fallback={<LoadingStatus>문제집을 불러오는 중…</LoadingStatus>}
            >
              <LicenseQuiz active={tab === key} />
            </Suspense>
          ) : null}
        </div>
      ))}
    </section>
  );
}
