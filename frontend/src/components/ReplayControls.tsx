import { useEffect, useState } from "react";
import type { Place, Preferences, PreferenceLevel } from "../types/driveUp";
import { Button, Notice } from "./ui";
import { isNativeApp, nativeRequest } from "../lib/native";
import { parsePlace } from "../api/http/contract";

type Sample = {
  id: string;
  origin: Place;
  destination: Place;
  observed_date: string;
};

/** Development-only controls; reuse the existing palette, cards and inputs. */
export default function ReplayControls({
  preferences,
  onApply,
  origin,
  destination,
}: {
  preferences: Preferences | null;
  origin: Place | null;
  destination: Place | null;
  onApply: (sample: Sample, preferences: Preferences) => void;
}) {
  const [samples, setSamples] = useState<Sample[]>([]);
  const [sampleId, setSampleId] = useState("S01");
  const [error, setError] = useState("");
  const [open, setOpen] = useState(true);
  const [draft, setDraft] = useState<Preferences>({
    left_turn: 2,
    uturn: 3,
    congestion: 2,
    max_extra_minutes: 10,
  });
  useEffect(() => {
    if (preferences) setDraft(preferences);
  }, [preferences]);
  useEffect(() => {
    const controller = new AbortController();
    (isNativeApp()
      ? nativeRequest("replay.samples", {}, controller.signal)
      : fetch("/api/v1/replay/samples", { signal: controller.signal }).then(
          async (response) => {
            if (!response.ok)
              throw new Error("저장 표본 목록을 불러오지 못했어요.");
            return response.json();
          },
        )
    )
      .then((raw: unknown) => {
        if (!raw || typeof raw !== "object")
          throw new Error("저장 표본 형식 오류");
        const result = raw as Record<string, unknown>;
        if (
          result.mode !== "REPLAY" ||
          result.live_api_calls !== 0 ||
          !Array.isArray(result.items)
        ) {
          throw new Error("저장 응답 재생 서버를 확인해 주세요.");
        }
        setSamples(
          result.items.map((raw: unknown) => {
            if (!raw || typeof raw !== "object")
              throw new Error("저장 표본 형식 오류");
            const item = raw as Record<string, unknown>;
            if (
              typeof item.id !== "string" ||
              typeof item.observed_date !== "string"
            )
              throw new Error("저장 표본 식별 오류");
            return {
              id: item.id,
              observed_date: item.observed_date,
              origin: parsePlace(item.origin, "sample.origin"),
              destination: parsePlace(item.destination, "sample.destination"),
            };
          }),
        );
      })
      .catch((reason) => {
        if (!controller.signal.aborted) setError(String(reason.message));
      });
    return () => controller.abort();
  }, []);
  const sample = samples.find((item) => item.id === sampleId);
  useEffect(() => {
    const matching = samples.find(
      (item) =>
        origin &&
        destination &&
        item.origin.latitude === origin.latitude &&
        item.origin.longitude === origin.longitude &&
        item.destination.latitude === destination.latitude &&
        item.destination.longitude === destination.longitude,
    );
    if (matching) setSampleId(matching.id);
  }, [samples, origin, destination]);
  return (
    <section
      className="mx-5 mt-4 rounded-card bg-panel p-4 lg:mx-8"
      aria-label="저장된 실제 경로 시연"
    >
      <p className="text-[15px] font-semibold text-muted">
        REPLAY · 저장된 실제 Kakao 응답 · 추가 호출 없음
      </p>
      <details
        className="mt-2"
        open={open}
        onToggle={(event) => setOpen(event.currentTarget.open)}
      >
        <summary data-action="quiet" className="cursor-pointer text-[15px]">
          표본·운전 성향 선택
        </summary>
        {error && (
          <Notice tone="error" title="재생 연결 확인">
            {error}
          </Notice>
        )}
        <label className="mt-3 block text-[14px] text-muted">
          시연 표본
          <select
            aria-label="시연 표본"
            className="mt-1 min-h-11 w-full rounded-pill bg-mist px-3 text-ink"
            value={sampleId}
            onChange={(event) => setSampleId(event.target.value)}
          >
            {samples.map((item) => (
              <option key={item.id} value={item.id}>
                {item.id} {item.origin.name} → {item.destination.name}
              </option>
            ))}
          </select>
        </label>
        <div className="mt-3 grid grid-cols-2 gap-2">
          {(
            [
              ["left_turn", "좌회전 부담"],
              ["uturn", "유턴 부담"],
              ["congestion", "혼잡 부담"],
              ["right_turn", "우회전 부담"],
              ["complex_maneuver", "복잡 안내 부담"],
            ] as const
          ).map(([key, label]) => (
            <label className="text-[14px] text-muted" key={key}>
              {label}
              <select
                aria-label={label}
                className="mt-1 min-h-11 w-full rounded-pill bg-mist px-3 text-ink"
                value={draft[key] ?? ""}
                onChange={(event) => {
                  const next = { ...draft };
                  if (event.target.value === "")
                    delete next[key as "right_turn" | "complex_maneuver"];
                  else
                    next[key] = Number(event.target.value) as PreferenceLevel;
                  setDraft(next);
                }}
              >
                {(key === "right_turn" || key === "complex_maneuver") && (
                  <option value="">기본 계산</option>
                )}
                {[0, 1, 2, 3, 4].map((level) => (
                  <option key={level} value={level}>
                    {level} ·{" "}
                    {["없음", "낮음", "보통", "높음", "매우 높음"][level]}
                  </option>
                ))}
              </select>
            </label>
          ))}
          <label className="text-[14px] text-muted">
            추가 허용시간(분)
            <input
              aria-label="추가 허용시간(분)"
              type="number"
              min={0}
              max={30}
              step={1}
              className="mt-1 min-h-11 w-full rounded-pill bg-mist px-3 text-ink"
              value={draft.max_extra_minutes}
              onChange={(event) =>
                setDraft({
                  ...draft,
                  max_extra_minutes: Math.max(
                    0,
                    Math.min(30, Math.trunc(Number(event.target.value))),
                  ),
                })
              }
            />
          </label>
        </div>
        <p className="my-3 text-[13px] text-muted">
          {sample?.observed_date} 수집 자료입니다. 현재 교통이 아니며, 지도
          영역에서 카카오 지도 연결 상태를 확인해 주세요. 경로선은 저장된 도로
          좌표를 사용합니다.
        </p>
        <Button
          className="w-full"
          disabled={!sample || !preferences}
          onClick={() => {
            if (sample) {
              setOpen(false);
              onApply(sample, draft);
            }
          }}
        >
          저장 응답으로 비교
        </Button>
      </details>
    </section>
  );
}
