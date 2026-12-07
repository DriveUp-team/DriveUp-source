import { useEffect, useId, useRef, useState } from "react";
import type { Preferences, PreferenceLevel } from "../types/driveUp";
import { useBackLayer } from "../navigation/useScreenBack";
import { Button, IconBtn, SampleTag } from "./ui";
import "./preferences-editor.css";

const preferenceFields = [
  ["left_turn", "좌회전 부담"],
  ["right_turn", "우회전 부담"],
  ["uturn", "유턴 부담"],
  ["congestion", "혼잡 부담"],
  ["complex_maneuver", "복잡 안내 부담"],
] as const;

const preferenceLevels = [
  [0, "없음"],
  [1, "낮음"],
  [2, "보통"],
  [3, "높음"],
  [4, "매우 높음"],
] as const;

const optionalPreferenceLevels = [
  [undefined, "따로 정하지 않음"],
  ...preferenceLevels,
] as const;

function PreferenceDropdown({
  label,
  detail,
  value,
  optional,
  disabled,
  open,
  onOpenChange,
  onSelect,
}: {
  label: string;
  detail?: string;
  value: PreferenceLevel | undefined;
  optional: boolean;
  disabled: boolean;
  open: boolean;
  onOpenChange(open: boolean): void;
  onSelect(value: PreferenceLevel | undefined): void;
}) {
  const labelId = useId();
  const valueId = useId();
  const listId = useId();
  const group = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const activeOption = useRef<HTMLButtonElement>(null);
  const keyboardNavigation = useRef(false);
  const options = optional ? optionalPreferenceLevels : preferenceLevels;
  const selected = Math.max(
    0,
    options.findIndex(([level]) => level === value),
  );
  const [active, setActive] = useState(selected);

  useEffect(() => {
    if (!open) return;
    const dismiss = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        !group.current?.contains(event.target)
      )
        onOpenChange(false);
    };
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [onOpenChange, open]);

  useEffect(() => {
    if (open && keyboardNavigation.current)
      activeOption.current?.scrollIntoView({ block: "nearest" });
  }, [active, open]);

  function expand(fromKeyboard: boolean) {
    keyboardNavigation.current = fromKeyboard;
    setActive(selected);
    onOpenChange(true);
  }

  function choose(index: number) {
    onSelect(options[index][0]);
    onOpenChange(false);
    trigger.current?.focus({ preventScroll: true });
  }

  return (
    <div
      ref={group}
      className="pref-setting-row"
      onBlur={(event) => {
        if (open && !event.currentTarget.contains(event.relatedTarget))
          onOpenChange(false);
      }}
    >
      <button
        ref={trigger}
        type="button"
        role="combobox"
        aria-labelledby={labelId}
        aria-describedby={valueId}
        aria-controls={open ? listId : undefined}
        aria-expanded={open}
        aria-activedescendant={open ? `${listId}-${active}` : undefined}
        disabled={disabled}
        className="pref-setting-trigger"
        onClick={() => (open ? onOpenChange(false) : expand(false))}
        onKeyDown={(event) => {
          switch (event.key) {
            case "ArrowUp":
            case "ArrowDown":
              event.preventDefault();
              if (open) {
                keyboardNavigation.current = true;
                const direction = event.key === "ArrowDown" ? 1 : -1;
                setActive((index) =>
                  Math.max(0, Math.min(options.length - 1, index + direction)),
                );
              } else expand(true);
              break;
            case "Home":
            case "End":
              if (!open) break;
              event.preventDefault();
              keyboardNavigation.current = true;
              setActive(event.key === "Home" ? 0 : options.length - 1);
              break;
            case "Enter":
            case " ":
              event.preventDefault();
              if (open) choose(active);
              else expand(true);
              break;
            case "Escape":
              if (!open) break;
              event.preventDefault();
              event.stopPropagation();
              onOpenChange(false);
              break;
          }
        }}
      >
        <span className="pref-setting-name">
          <span id={labelId}>{label}</span>
          {detail && <small>{detail}</small>}
        </span>
        <span className="pref-setting-value" id={valueId}>
          {options[selected][1]}
        </span>
        <span className="grid size-4 shrink-0 place-items-center" aria-hidden>
          <span
            className={`size-2 rounded-[1px] border-r-2 border-b-2 border-current transition-transform motion-reduce:transition-none ${open ? "translate-y-0.5 -rotate-135 text-route" : "-translate-y-0.5 rotate-45 text-muted"}`}
          />
        </span>
      </button>
      {open && (
        <div
          id={listId}
          role="listbox"
          aria-labelledby={labelId}
          className="pref-setting-menu"
        >
          {options.map(([level, text], index) => (
            <button
              key={text}
              ref={index === active ? activeOption : undefined}
              id={`${listId}-${index}`}
              type="button"
              role="option"
              aria-selected={index === selected}
              tabIndex={-1}
              className={`flex min-h-11 items-center justify-between gap-3 rounded-[13px] px-3 py-2 text-left text-ink hover:bg-mist ${index === selected ? "bg-route-soft" : "font-normal"} ${index === active && index !== selected ? "bg-mist" : ""}`}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => choose(index)}
            >
              {text}
              {index === selected && (
                <span className="text-route" aria-hidden>
                  ✓
                </span>
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** Preferences only. Choosing places and starting a search belongs to Home. */
export default function PreferencesEditor({
  value,
  onSave,
  onBack,
  accountScoped = false,
}: {
  value: Preferences;
  onSave: (value: Preferences) => void | Promise<void>;
  onBack: () => void;
  accountScoped?: boolean;
}) {
  const [draft, setDraft] = useState(value);
  const storedDistanceMinutes = value.max_extra_minutes_per_100km;
  const hasLegacyMemberTime = accountScoped && storedDistanceMinutes == null;
  const isDistanceBased = accountScoped || storedDistanceMinutes != null;
  const [extraMinutes, setExtraMinutes] = useState(
    hasLegacyMemberTime
      ? ""
      : String(storedDistanceMinutes ?? value.max_extra_minutes),
  );
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [openPreference, setOpenPreference] = useState<
    (typeof preferenceFields)[number][0] | null
  >(null);
  useBackLayer(
    openPreference ? () => setOpenPreference(null) : saving ? () => {} : null,
  );
  const savingRef = useRef(false);
  const minutesHintId = useId();
  const minutesErrorId = useId();
  const minutes = Number(extraMinutes);
  const empty = extraMinutes.trim() === "";
  const valid = empty
    ? hasLegacyMemberTime
    : Number.isInteger(minutes) && minutes >= 0 && minutes <= 30;
  return (
    <section className="preferences-editor" aria-labelledby="pref-editor-title">
      <header className="pref-page-header">
        <IconBtn label="이전 화면으로" disabled={saving} onClick={onBack}>
          ←
        </IconBtn>
        <h1 id="pref-editor-title">내 운전 성향</h1>
        {!accountScoped && <SampleTag />}
      </header>
      <form
        className="pref-settings-form"
        aria-busy={saving}
        noValidate
        onSubmit={async (e) => {
          e.preventDefault();
          if (valid && !savingRef.current) {
            savingRef.current = true;
            setSaving(true);
            setOpenPreference(null);
            setError("");
            try {
              const next = { ...draft };
              if (!empty) {
                const key = isDistanceBased
                  ? "max_extra_minutes_per_100km"
                  : "max_extra_minutes";
                next[key] = minutes;
              }
              await onSave(next);
            } catch {
              setError(
                accountScoped
                  ? "성향을 저장하지 못했어요. 로그인 상태와 연결을 확인해 주세요."
                  : "성향을 저장하지 못했어요. 기기의 저장 공간 설정을 확인해 주세요.",
              );
            } finally {
              savingRef.current = false;
              setSaving(false);
            }
          }
        }}
      >
        <section aria-labelledby="pref-burden-title" className="pref-burden">
          <h2 id="pref-burden-title">운전할 때 느끼는 부담</h2>
          {preferenceFields.map(([key, label]) => (
            <PreferenceDropdown
              key={key}
              label={label}
              detail={
                key === "complex_maneuver"
                  ? "연달아 나오는 갈림길과 합류 구간"
                  : undefined
              }
              value={draft[key]}
              optional={key === "right_turn" || key === "complex_maneuver"}
              disabled={saving}
              open={openPreference === key}
              onOpenChange={(open) => setOpenPreference(open ? key : null)}
              onSelect={(level) =>
                setDraft((previous) => {
                  const next = { ...previous };
                  if (level !== undefined) next[key] = level;
                  else if (key === "right_turn" || key === "complex_maneuver")
                    delete next[key];
                  return next;
                })
              }
            />
          ))}
        </section>
        <div className="pref-time">
          <label className="pref-time-label">
            {isDistanceBased
              ? "100km당 추가 허용 시간"
              : "더 편한 길이라면 추가로 괜찮은 시간"}
            <span className="pref-time-field">
              <input
                disabled={saving}
                aria-label={
                  isDistanceBased
                    ? "100km당 추가 허용 시간(분)"
                    : "추가 허용시간(분)"
                }
                aria-invalid={!valid}
                aria-describedby={`${minutesHintId}${!valid ? ` ${minutesErrorId}` : ""}`}
                type="number"
                inputMode="numeric"
                required={!hasLegacyMemberTime}
                min={0}
                max={30}
                step={1}
                placeholder={hasLegacyMemberTime ? "0~30" : undefined}
                className="pref-time-input"
                value={extraMinutes}
                onChange={(e) => setExtraMinutes(e.target.value)}
              />
              <span aria-hidden="true" className="pref-time-unit">
                분
              </span>
            </span>
          </label>
          <p id={minutesHintId} className="pref-time-hint">
            {hasLegacyMemberTime
              ? `기존 설정은 경로 전체 기준 ${value.max_extra_minutes}분이에요. 새 값을 입력하면 100km당으로 적용돼요.`
              : isDistanceBased
                ? "편한 길을 위해 더 쓸 수 있는 시간이에요. 0~30분까지 정해요."
                : "경로 전체에 더 걸려도 괜찮은 시간을 0~30분으로 정해요."}
          </p>
          {!valid && (
            <p
              id={minutesErrorId}
              role="alert"
              className="text-[14px] text-error"
            >
              0~30 사이의 정수로 입력해 주세요.
            </p>
          )}
        </div>
        <Button className="w-full" disabled={!valid} loading={saving}>
          {saving ? "저장 중…" : "내 성향 저장"}
        </Button>
        {error && (
          <p role="alert" className="text-[14px] text-error">
            {error}
          </p>
        )}
      </form>
      <p className="pref-storage-note">
        {accountScoped
          ? "성향은 로그인한 계정에 저장돼요."
          : "성향은 이 기기에 저장돼요."}
      </p>
    </section>
  );
}
